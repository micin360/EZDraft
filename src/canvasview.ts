/**
 * Beat Board – Plátno (canvas): the third view of the same cards (D-050 … D-058).
 *
 * DOM only; the maths is in canvas.ts, the gestures in gesture.ts. The view never changes the data
 * on its own: every change goes through BoardHost.mutate (undo step + save / sync), and only when a
 * gesture ends (pointer up), never while moving. Opening the canvas, panning, zooming and selecting
 * write nothing; the pan / zoom lives in the local view settings (view.canvas, not synchronised).
 *
 * Rendering: the world is one element moved by a CSS transform; cards are kept in a map by id and
 * only the ones in (or near) the view are in the DOM; a card is rebuilt only when what it shows
 * changed. One SVG layer under the cards draws the causal links of stage 2 (D-111).
 */
import { shortcutLetter } from './keys';
import { Beat, BeatBoardData, CARD_TYPE_LABELS, CARD_TYPES, CardType, CanvasView as ViewState } from './types';
import { actIndexAt, actRanges, cardTypeOf, fmtMin } from './story';
import {
  arrange,
  beatColor,
  CARD_H,
  CARD_W,
  centerOn,
  fitView,
  idsInRect,
  laneForPoint,
  Layout,
  layout,
  MAX_ZOOM,
  MIN_ZOOM,
  moveCards,
  newCardAt,
  normRect,
  snapTo,
  Rect,
  tabTarget,
  canvasTabIndex,
  storyPositions,
  edgeBottom,
  emptyActions,
  moreItems,
  laneLabelAction,
  laneTitle,
  laneGestureKind,
  toScreen,
  toWorld,
  visibleIds,
  wheelViewport,
  zoomAt,
  selectOnLeave,
  emptyState,
  panBy,
  type LeaveReason,
} from './canvas';
import { DOUBLE_MS, Gestures, GestureEnv, Intent, PointerKind, PointerSample } from './gesture';
import type { SceneInfo } from './scenes';
import { MenuItem, menuButton, showContextMenu } from './contextmenu';
import { getSetting } from './settings';
import { askSelectLeave, dismissSelectLeave } from './settingsview';
import { buttonName } from './btnname';
import { sceneLabelOf } from './beatscenes';
import { addLink, LINK_KIND_LABELS, LINK_KINDS, linkLine, removeLink, reverseLink, setLinkKind, setLinkTarget, shownLinks, timeConflict, type Box, type LinkKind } from './links';
import { chronoRanks, hasChrono } from './chrono';
import { plural, pluralForm } from './workspacestatus';

/** The canvas is locked (D-090 (4)): what it says and the way out it offers. */
export interface CanvasLockInfo {
  text: string;
  action?: { label: string; run(): void };
}

/** What the canvas may use from the Beat Board (implemented by BeatBoard). */
export interface BoardHost {
  data(): BeatBoardData;
  scenes(): SceneInfo[];
  readOnly(): boolean;
  /**
   * Positions and types may not be changed now (D-090 (4)) – moving, typing, „Uspořádat“ and new cards
   * at a place are off; deleting and looking around stay. Null = not locked (always null when read-only).
   */
  canvasLock(): CanvasLockInfo | null;
  /** Something locked was tried: say why (a short notice). */
  lockedAttempt(): void;
  /** Selected beat ids (shared with the other views). */
  selection(): ReadonlySet<string>;
  select(ids: string[], mode: 'replace' | 'add' | 'toggle'): void;
  /** The only write path: undo point, change, save / sync, re-render. No-op when read-only. */
  mutate(fn: (d: BeatBoardData) => void, opts?: { tag?: string }): void;
  /** The only delete path (asks when needed). */
  deleteBeats(ids: string[]): void;
  setTypes(ids: string[], t: CardType): void;
  /** „Linka ▸“ – the cards' lane, the same submenu in every view (#195). */
  laneMenu(ids: string[]): MenuItem;
  /** Lane for a new card (same rule as "+ Beat"). */
  laneForNew(): string;
  laneVisible(laneId: string): boolean;
  /** A card the filters show (its lane and the status filter, #525); a hidden card is not drawn. */
  cardVisible(b: Beat): boolean;
  /** The highlight (#165 / #166): cards and links that stay undimmed; null = nothing highlighted. */
  highlight(): { ids: ReadonlySet<string>; links: ReadonlySet<string> } | null;
  /** Why a card is dimmed by the highlight (its tooltip; the same words in all three views). */
  dimNote(id: string): string;
  /** Turns the lane filter off (all lanes shown). */
  showAllLanes(): void;
  /** Turns the status filter off (#525). */
  showAllStatuses(): void;
  /** The status filter is on (#525). */
  statusFiltered(): boolean;
  /** An act's assignment and status as chips for its ruler label (#525); null = none. */
  actChips(actId: string): HTMLElement | null;
  /** Selects a lane (its name tapped in the ruler, #138): the inspector shows it. */
  selectLane(laneId: string): void;
  focusInspector(): void;
  /** The structure templates menu (same as „Struktura ▾“) at `anchor`; the focus falls back to `fallback`. */
  showTemplates(anchor: HTMLElement, fallback: HTMLElement): void;
  /** A gesture ended: collaborators' changes waiting meanwhile can be shown now. */
  gestureEnded(): void;
  /** Edits a link in the inspector (its label field focused, D-111). */
  focusLink(linkId: string): void;
  /** A card's tags as drawn on it in every view (#256); null = none. */
  tagMarks(id: string): HTMLElement | null;
  /** What a card's tags say (its name for screen readers; also its redraw signature with `tagSig`). */
  tagsText(id: string): string;
  tagSig(id: string): string;
  /** A card's text with its citations as labels (#286, D-194); none = as plain text. */
  cardText?(text: string): HTMLElement;
  /** A card's text as it reads (citations from their sources now – a card redraws when they change). */
  readText?(text: string): string;
  /** H / Shift+H: the next / previous story value of the cards (#256). */
  cycleValue(ids: string[], dir: 1 | -1): void;
  /** The cards' tags in their menu (#256) – the same submenus in every view. */
  tagMenus(ids: string[]): MenuItem[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const TYPE_ICON: Record<CardType, string> = {
  scene: 'M2 6.5h12v7.5H2zM2 6.5l1.6-3.3h2.8L4.8 6.5M7.2 6.5l1.6-3.3h2.8L10 6.5',
  note: 'M3 2h7l3 3v9H3zM10 2v3h3M5.5 8.5h5M5.5 11h5',
  turn: 'M9.5 1.5L3.5 9H8l-1.5 5.5L12.5 7H8z',
};

/** „1 kartičku“, „2 kartičky“, „5 kartiček“ – after a verb (Smazat, Uspořádat; #485). */
export const cardsAcc = (n: number) => plural(n, 'kartičku', 'kartičky', 'kartiček');

/** A verb in the past with the cards: („Vybrán“) „Vybrána 1 kartička“, „Vybrány 2 kartičky“, „Vybráno 5 kartiček“ (#485). */
export const cardsDone = (stem: string, n: number) => `${stem}${pluralForm(n, 'a', 'y', 'o')} ${plural(n, 'kartička', 'kartičky', 'kartiček')}`;

/** What a lasso selected: „Vybrána 1 kartička.“ … (#485). */
export const selectedText = (n: number) => `${cardsDone('Vybrán', n)}.`;

/** Card type icon (inline SVG, no icon library); used by all three views. */
export function typeIcon(t: CardType, cls = 'bb-ico'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', TYPE_ICON[t]);
  svg.append(p);
  return svg;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function btn(cls: string, text: string, label: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  // The name = the visible text; the explanation is the tooltip / description (#130).
  const name = buttonName(text, label);
  if (name) b.setAttribute('aria-label', name);
  b.title = label;
  return b;
}

/** Off-screen margin (px) of rendered cards: panning a little never shows a gap. */
const MARGIN = 400;

interface CardNode {
  el: HTMLElement;
  sig: string;
}

export class CanvasView {
  readonly el: HTMLElement;
  private world: HTMLElement;
  private bandsEl: HTMLElement;
  private cardsEl: HTMLElement;
  private rulerTop: HTMLElement;
  private rulerLeft: HTMLElement;
  private lassoEl: HTMLElement;
  private hud: HTMLElement;
  private zoomLabel: HTMLElement;
  private arrangeBtn: HTMLButtonElement;
  private readonly arrangeTitle = 'Uložit automatické rozložení podle aktů a linek (vybraným kartičkám, jinak všem)';
  /** „Vybrat“ (D-061 C1): one finger on empty space draws a lasso, taps add to the selection. */
  private selectBtn: HTMLButtonElement;
  private selectMode = false;
  /** Auto-scroll at the edge (C2): speed, its frame, and the last pointer sample to replay. */
  private scrollV = { vx: 0, vy: 0 };
  private scrollFrame = 0;
  private scrollAt = 0;
  private lastSample: PointerSample | null = null;
  /** The move being previewed (also for cards rendered only while it runs). */
  private moving: { ids: string[]; dx: number; dy: number; free: boolean } | null = null;
  /** How much of the canvas the inspector's bottom sheet covers (narrow window, D-068). */
  private sheetPx = 0;
  private revealTimer = 0;
  /** When the last press on the canvas started. */
  private downAt = -Infinity;
  /** The lane whose name in the ruler the running gesture began on, and with what (#138). */
  private downLane: string | null = null;
  private downKind: PointerKind = 'mouse';
  private laneTip: HTMLElement;
  private laneTipTimer = 0;
  private helpBtn!: HTMLButtonElement;
  /** „Více ▾“ – on a phone „Uspořádat“ and the help move into its menu (#136). */
  private moreBtn!: HTMLButtonElement;
  private helpEl!: HTMLElement;
  /** A view change replays the pointer into the gesture (not again from inside that replay). */
  private replaying = false;
  /** Causal links (D-111): their SVG layer, the selected link, a link being drawn from a card's handle, picking its other card. */
  private linksEl: SVGSVGElement;
  private selLink: string | null = null;
  private linking: { from: string; pointer: number; x0: number; y0: number; moved: boolean } | null = null;
  private pick: { from: string; link?: string } | null = null;
  /** The selected cards at the last render: a new selection ends a selected link. */
  private selSig = '';
  /** The click that follows releasing the handle is not a pick (see linkMove). */
  private skipClickUntil = 0;

  /** A moved card at its preview place: snapped like the stored result (no jump at release); Alt = no grid. */
  private placeMoved(_id: string, el: HTMLElement, p: { x: number; y: number }, m: { dx: number; dy: number; free: boolean }) {
    const s = (v: number) => (m.free ? Math.round(v) : snapTo(v));
    el.classList.add('dragging');
    el.style.transform = `translate(${s(p.x + m.dx)}px, ${s(p.y + m.dy)}px)`;
  }
  /** The leaving question was asked since „Vybrat“ was turned on (asked at most once, D-067). */
  private selectAsked = false;
  private hintEl: HTMLElement;
  /** Bar of the locked canvas (D-090 (4)). */
  private lockEl: HTMLElement;
  private emptyEl: HTMLElement;
  private live: HTMLElement;
  private cards = new Map<string, CardNode>();
  private bandsSig = '';
  private lay: Layout | null = null;
  private g = new Gestures();
  private spaceHeld = false;
  private timer = 0;
  /** Viewport at the last culling pass (re-cull only after a real pan / zoom). */
  private culledAt: ViewState | null = null;
  private frame = 0;
  private shown = false;

  constructor(private host: BoardHost) {
    this.el = h('div', 'cv');
    this.el.tabIndex = 0;
    this.el.setAttribute('role', 'region');
    this.world = h('div', 'cv-world');
    this.bandsEl = h('div', 'cv-bands');
    this.bandsEl.setAttribute('aria-hidden', 'true');
    // Causal links (D-111); not for screen readers – the inspector lists every link of a card.
    const links = (this.linksEl = document.createElementNS(SVG_NS, 'svg'));
    links.setAttribute('class', 'cv-links');
    links.setAttribute('aria-hidden', 'true');
    // Only the cards form the list box (the controls, rulers and hints are outside it).
    this.cardsEl = h('div', 'cv-cards');
    this.cardsEl.setAttribute('role', 'listbox');
    this.cardsEl.setAttribute('aria-multiselectable', 'true');
    this.cardsEl.setAttribute('aria-label', 'Kartičky');
    this.world.append(this.bandsEl, links, this.cardsEl);
    this.rulerTop = h('div', 'cv-ruler cv-ruler-top');
    this.rulerLeft = h('div', 'cv-ruler cv-ruler-left');
    this.rulerTop.setAttribute('aria-hidden', 'true');
    this.rulerLeft.setAttribute('aria-hidden', 'true');
    this.lassoEl = h('div', 'cv-lasso');
    this.lassoEl.hidden = true;
    this.laneTip = h('div', 'cv-lane-tip');
    this.laneTip.hidden = true;
    this.hintEl = h('div', 'cv-hint');
    this.hintEl.hidden = true;
    this.lockEl = h('div', 'cv-lock');
    this.lockEl.setAttribute('role', 'status');
    this.lockEl.hidden = true;
    this.emptyEl = h('div', 'cv-empty');
    this.emptyEl.hidden = true;
    this.live = h('div', 'cv-live');
    this.live.setAttribute('aria-live', 'polite');

    // Floating controls (D-058)
    this.hud = h('div', 'cv-hud');
    this.hud.setAttribute('role', 'toolbar');
    this.hud.setAttribute('aria-label', 'Zobrazení plátna');
    const out = btn('btn', '−', 'Oddálit (Ctrl+kolečko)');
    out.addEventListener('click', () => this.zoomBy(1 / 1.25));
    this.zoomLabel = btn('btn cv-zoom', '100 %', 'Skutečná velikost 100 % (Shift+0)');
    this.zoomLabel.addEventListener('click', () => this.setZoom(1));
    const inn = btn('btn', '+', 'Přiblížit (Ctrl+kolečko)');
    inn.addEventListener('click', () => this.zoomBy(1.25));
    const fit = btn('btn', 'Vše', 'Zobrazit všechny kartičky (Shift+1)');
    fit.addEventListener('click', () => this.fit());
    this.arrangeBtn = btn('btn', 'Uspořádat', this.arrangeTitle);
    this.arrangeBtn.addEventListener('click', () => this.arrangeCards());
    this.selectBtn = btn('btn cv-select', 'Vybrat', 'Vybrat prstem: tažení po ploše kreslí laso, klepnutí přidává kartičky (Esc vypne)');
    this.selectBtn.setAttribute('aria-pressed', 'false');
    this.selectBtn.addEventListener('click', () => this.setSelectMode(!this.selectMode));
    this.helpBtn = btn('btn cv-help-btn', '?', 'Nápověda k ovládání plátna');
    this.helpBtn.setAttribute('aria-expanded', 'false');
    this.helpBtn.setAttribute('aria-controls', 'cv-help');
    this.helpBtn.addEventListener('click', () => this.toggleHelp());
    // On a phone (≤ 480 px, CSS) the rarer „Uspořádat“ and „?“ go into „Více ▾“; „Vybrat“ stays (#136).
    this.arrangeBtn.classList.add('cv-wide');
    this.helpBtn.classList.add('cv-wide');
    this.moreBtn = menuButton(btn('btn cv-more', 'Více ▾', 'Další ovládání plátna: uspořádat, nápověda'));
    this.moreBtn.addEventListener('click', () => this.showMore());
    this.hud.append(out, this.zoomLabel, inn, fit, this.selectBtn, this.arrangeBtn, this.helpBtn, this.moreBtn);
    this.helpEl = this.buildHelp();

    this.el.append(this.world, this.rulerTop, this.rulerLeft, this.lassoEl, this.hintEl, this.lockEl, this.emptyEl, this.hud, this.helpEl, this.laneTip, this.live);

    this.el.addEventListener('pointerdown', (e) => this.onDown(e));
    this.el.addEventListener('pointermove', (e) => this.onPointer(e, 'move'));
    this.el.addEventListener('pointerup', (e) => this.onPointer(e, 'up'));
    this.el.addEventListener('pointercancel', (e) => this.cancelPointer(e.pointerId));  // ignores pointers it doesn't hold
    this.el.addEventListener('lostpointercapture', (e) => {
      if (this.g.holds(e.pointerId)) this.cancelPointer(e.pointerId);
    });
    this.el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    // A link and the card picked for a link answer the click (their press starts no gesture, see onDown).
    this.el.addEventListener('click', (e) => this.onLinkClick(e));
    this.el.addEventListener('contextmenu', (e) => {
      if ((e.target as HTMLElement).closest('.cv-hud, .cv-help, .cv-lock')) return;
      e.preventDefault();
      // A right click on a link: the link's menu (D-111).
      const onLink = (e.target as Element).closest?.('[data-link]');
      if (onLink && !this.g.active) {
        const id = onLink.getAttribute('data-link')!;
        const at = this.local(e);
        this.selectLink(id);
        this.linkMenu(id, at.x, at.y);
        return;
      }
      // No pointer down (the menu key, Shift+F10, a cancelled touch): the canvas's menu, never a lane's.
      if (!this.g.active) this.downLane = null;
      const p = this.local(e);
      this.run(this.g.contextMenu(p.x, p.y, this.hitAt(e.target), this.env(), performance.now()));
    });
    this.el.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spaceHeld = false;
    });
    // Focus leaving the canvas (not moving to a card inside it – a mouse press focuses the card)
    // or the window losing focus ends a running gesture without changes.
    // The canvas itself is out of the Tab order while a card has the focus (D-099).
    this.el.addEventListener('focusin', (e) => {
      this.el.tabIndex = canvasTabIndex(!!(e.target as HTMLElement).closest?.('.cv-card'));
    });
    this.el.addEventListener('focusout', (e) => {
      if (e.relatedTarget instanceof Node && this.el.contains(e.relatedTarget)) return;
      this.el.tabIndex = canvasTabIndex(false);
      this.spaceHeld = false;
      if (this.g.active) this.run(this.g.cancel());
    });
    window.addEventListener('blur', () => {
      this.spaceHeld = false;
      if (this.g.active) this.run(this.g.cancel());
    });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.shown && this.render()).observe(this.el);
  }

  // ------------------------------------------------------------------ public

  /** A gesture is running: collaborators' re-renders wait until it ends. */
  isBusy(): boolean {
    return this.g.busy;
  }

  /** Shows the canvas (first time for this project: everything in view + a one-time hint). */
  show(revealId: string | null) {
    this.shown = true;
    // Back on the canvas: the question about leaving it is moot.
    dismissSelectLeave();
    const d = this.host.data();
    const first = !d.view.canvas;
    this.render();
    if (first) {
      this.fit();
      if (d.beats.length && !this.frozen()) {
        this.hintEl.textContent = 'Rozloženo automaticky podle aktů a linek. Přesuňte kartičky, kam chcete – uloží se jen ty, se kterými pohnete.';
        this.hintEl.hidden = false;
      }
    } else if (revealId) this.reveal(revealId);
  }

  /** The canvas is left (`reason`): see selectOnLeave for „Vybrat“ (D-067). */
  hide(reason: LeaveReason = 'view') {
    this.hideLaneTip();
    this.downLane = null;
    const was = this.shown;
    const leave = selectOnLeave({ on: this.selectMode, shown: was, asked: this.selectAsked, policy: getSetting('canvasSelectLeave'), reason });
    if (leave === 'off') this.setSelectMode(false);
    else if (leave === 'ask') {
      this.selectAsked = true;
      // After the caller's own step (focus in the editor …): the bar never takes the focus anyway.
      setTimeout(() => {
        // Turned off or back on the canvas meanwhile: nothing to ask.
        if (!this.selectMode || this.shown) return;
        askSelectLeave((choice) => {
          if (choice === 'off') this.setSelectMode(false);
        });
      });
    }
    this.shown = false;
    this.el.tabIndex = canvasTabIndex(false);
    this.autoscroll(0, 0);
    if (!this.helpEl.hidden) this.toggleHelp(false, false);
    this.endLinking();
    this.hintEl.hidden = true;
    cancelAnimationFrame(this.frame);
    if (this.g.active) this.run(this.g.cancel());
  }

  /** Brings a card into view (when switching to the canvas with a selection). */
  reveal(id: string) {
    const l = this.lay ?? layout(this.host.data());
    const p = l.pos.get(id);
    if (!p) return;
    const vp = this.vp();
    const { w } = this.size();
    const hh = this.viewH();
    const s = toScreen(vp, p);
    if (s.x >= 0 && s.y >= 0 && s.x + CARD_W * vp.zoom <= w && s.y + CARD_H * vp.zoom <= hh) return;
    this.setVp(centerOn(l, id, vp, w, hh));
  }

  /** The height of the canvas not covered by the bottom sheet. */
  private viewH(): number {
    return Math.max(1, this.size().h - this.sheetPx);
  }

  /**
   * The bottom sheet covers `px` of the canvas now (0 = none): „Zobrazit vše“, centring and auto-scroll
   * use what stays visible; the selected card is brought above the sheet (the view only, D-068).
   */
  setSheet(px: number, selected: string | null, high = false) {
    // At 85 % the controls are hidden (too little canvas is left above the sheet).
    this.el.classList.toggle('sheet-high', high && px > 0);
    if (px === this.sheetPx) return;
    this.sheetPx = px;
    this.el.style.setProperty('--cv-sheet-h', `${px}px`);
    if (high && px > 0) this.toggleHelp(false, false);
    if (!(this.shown && px > 0 && selected)) return;
    // Right after a press the view stays put (a double click must hit the same card), then the card
    // comes above the sheet if it is still selected.
    clearTimeout(this.revealTimer);
    const wait = Math.max(0, DOUBLE_MS + 50 - (performance.now() - this.downAt));
    this.revealTimer = window.setTimeout(() => {
      if (this.shown && this.sheetPx > 0 && this.host.selection().has(selected) && !this.g.busy) this.reveal(selected);
    }, wait);
  }

  fit() {
    const { w, h: hh } = this.size();
    const l = layout(this.host.data());
    const vis = [...l.pos].filter(([id]) => this.visibleBeat(id));
    let r: Rect | null = null;
    for (const [, p] of vis) {
      const x1 = Math.max(r ? r.x + r.w : -Infinity, p.x + CARD_W);
      const y1 = Math.max(r ? r.y + r.h : -Infinity, p.y + CARD_H);
      const x0 = Math.min(r ? r.x : Infinity, p.x);
      const y0 = Math.min(r ? r.y : Infinity, p.y);
      r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    // Leave room for the rulers (top / left; narrower next to the inspector) and the controls (bottom).
    const rw = this.rulerLeft.offsetWidth || 132;
    const rh = this.rulerTop.offsetHeight || 32;
    // The controls' real height (one or two rows, #129) + their bottom margin; hidden at 85 %.
    const hud = this.el.classList.contains('sheet-high') ? 0 : (this.hud.offsetHeight || 42) + 14;
    const vp = fitView(r, w - rw, hh - this.sheetPx - rh - hud, 32);
    this.setVp({ ...vp, x: vp.x + rw, y: vp.y + rh });
  }

  zoomBy(f: number) {
    const { w } = this.size();
    this.setVp(zoomAt(this.vp(), f, { x: w / 2, y: this.viewH() / 2 }));
  }

  setZoom(z: number) {
    this.zoomBy(z / this.vp().zoom);
  }

  /** "Uspořádat": stores the automatic layout of the selected cards (else all); one undo step. */
  arrangeCards() {
    if (this.host.readOnly()) return;
    if (this.host.canvasLock()) return this.host.lockedAttempt();
    const sel = [...this.host.selection()];
    this.host.mutate((d) => arrange(d, sel.length ? sel : undefined));
    this.say(sel.length ? `${cardsDone('Uspořádán', sel.length)}.` : 'Uspořádány všechny kartičky.');
  }

  /** Keys while the canvas has the focus; true = handled. */
  onKey(e: KeyboardEvent): boolean {
    if (!this.el.contains(e.target as Node)) return false;
    const mod = e.ctrlKey || e.metaKey;
    // Ctrl/Cmd + = / − zoom the canvas (not the script) while the focus is anywhere on the canvas,
    // its own controls included (D-060). The keys of the script zoom in main.ts, plus the numpad ones.
    if (mod && !e.altKey && (e.code === 'Equal' || e.code === 'NumpadAdd')) return this.done(e, () => this.zoomBy(1.25));
    if (mod && !e.altKey && (e.code === 'Minus' || e.code === 'NumpadSubtract')) return this.done(e, () => this.zoomBy(1 / 1.25));
    // Everything else only while the canvas itself has the focus – not on its own controls (Space /
    // Enter / arrows / Tab on a button keep their meaning).
    if (e.key === 'Escape' && !this.helpEl.hidden) return this.done(e, () => this.toggleHelp(false));
    // Esc turns „Vybrat“ off also with the focus on its button (the panel's keys are its own otherwise).
    if (e.key === 'Escape' && this.selectMode && !this.g.busy) return this.done(e, () => this.setSelectMode(false));
    // Keys inside the controls, the help or the empty state are theirs (never a move / delete of cards).
    if ((e.target as HTMLElement).closest('.cv-hud, .cv-help, .cv-empty, .cv-lock')) return false;
    if (!this.pick) this.hintEl.hidden = true;
    const ro = this.host.readOnly();
    const sel = [...this.host.selection()];
    if (e.code === 'Space' && !mod) {
      e.preventDefault();
      this.spaceHeld = true;
      return true;
    }
    if (e.key === 'Escape' && (this.pick || this.linking)) return this.done(e, () => this.endLinking('Propojení zrušeno.'));
    if (e.key === 'Escape' && this.selLink) return this.done(e, () => this.selectLink(null));
    // Delete is the link's only while it is selected and the focus is not on a card (Tab moves it there).
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selLink && !(e.target as HTMLElement).closest('.cv-card')) {
      const id = this.selLink;
      return this.done(e, () => this.linkEdit(() => removeLink(this.host.data(), id), 'Vazba smazána.'));
    }
    if (e.key === 'Escape' && this.g.busy) {
      this.run(this.g.escape());
      return true;
    }
    // Shortcuts by physical key (e.code): the number row gives "+ ě š …" on a Czech keyboard.
    if (!mod && !e.altKey && e.shiftKey && e.code === 'Digit1') return this.done(e, () => this.fit());
    if (!mod && !e.altKey && e.shiftKey && e.code === 'Digit0') return this.done(e, () => this.setZoom(1));
    if (!mod && !e.altKey && (e.code === 'NumpadAdd' || e.code === 'Equal' || (e.key === '+' && !e.code.startsWith('Digit')))) return this.done(e, () => this.zoomBy(1.25));
    if (!mod && !e.altKey && (e.code === 'NumpadSubtract' || e.code === 'Minus' || (e.key === '-' && !e.code.startsWith('Digit')))) return this.done(e, () => this.zoomBy(1 / 1.25));
    // H / Shift+H: the story value of the selected cards (#256), as on the timeline and in the acts.
    if (!mod && !e.altKey && shortcutLetter(e) === 'h' && sel.length) {
      if (!ro) this.host.cycleValue(sel, e.shiftKey ? -1 : 1);
      e.preventDefault();
      return true;
    }
    const digit = /^(?:Digit|Numpad)([123])$/.exec(e.code);
    if (digit && !mod && !e.altKey && !e.shiftKey) {
      if (!ro && sel.length) this.host.setTypes(sel, CARD_TYPES[Number(digit[1]) - 1]);
      e.preventDefault();
      return true;
    }
    if (mod && !e.altKey && shortcutLetter(e) === 'a') {
      return this.done(e, () => this.host.select(this.host.data().beats.filter((b) => this.host.cardVisible(b)).map((b) => b.id), 'replace'));
    }
    if (e.key === 'Tab' && !mod && !e.altKey) {
      if (this.selLink) this.selectLink(null); // the keyboard goes back to the cards
      const cur = sel[sel.length - 1] ?? null;
      const next = tabTarget(this.host.data(), cur, e.shiftKey ? -1 : 1, (id) => this.visibleBeat(id), e.target === this.el);
      // Past the last (Shift: first) card, Tab leaves the canvas – to its control panel (D-060).
      if (!next) return false;
      return this.done(e, () => {
        this.host.select([next], 'replace');
        this.reveal(next);
        (this.cards.get(next)?.el as HTMLElement | undefined)?.focus({ preventScroll: true });
      });
    }
    if (e.key === 'Enter' && sel.length === 1) return this.done(e, () => this.host.focusInspector());
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) {
      return this.done(e, () => !ro && this.host.deleteBeats(sel));
    }
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const a = arrows[e.key];
    if (a && !mod) {
      return this.done(e, () => {
        if (ro || !sel.length) return;
        if (this.host.canvasLock()) return this.host.lockedAttempt();
        const step = e.shiftKey ? 50 : 10;
        this.host.mutate((d) => moveCards(d, layout(d), sel, a[0] * step, a[1] * step, e.altKey), { tag: 'arrow' });
      });
    }
    return false;
  }

  /** (Re)renders what changed: bands, visible cards, rulers, controls. Cheap when nothing changed. */
  render() {
    if (!this.shown) return;
    // A focused card removed from the page sends no focusout: the canvas is a Tab stop again (D-099).
    const f = document.activeElement;
    this.el.tabIndex = canvasTabIndex(!!f && f !== this.el && this.el.contains(f) && !!(f as HTMLElement).closest('.cv-card'));
    const d = this.host.data();
    // Links (D-111): another selection of cards ends a selected link (Delete is the cards' again); a card
    // the link was being drawn from that is gone (deleted, undone, by a colleague) ends the drawing.
    const selSig = [...this.host.selection()].join('\n');
    if (selSig !== this.selSig) {
      this.selSig = selSig;
      this.selLink = null;
    }
    const from = this.pick?.from ?? this.linking?.from;
    const gone = (id: string | undefined) => !!id && !d.beats.some((b) => b.id === id);
    if (gone(from) || (this.pick?.link && !d.canvas.links?.[this.pick.link])) this.endLinking('Kartička nebo vazba mezitím zmizela – propojení zrušeno.');
    const l = (this.lay = layout(d));
    const vp = this.vp();
    this.renderBands(l);
    this.renderCards(l, vp);
    this.renderLinks(l);
    this.applyViewport();
    const ro = this.host.readOnly();
    const lock = ro ? null : this.host.canvasLock();
    this.arrangeBtn.hidden = ro;
    this.arrangeBtn.disabled = !!lock;
    this.arrangeBtn.title = lock ? 'Plátno je zatím zamčené – podrobnosti v pruhu nahoře.' : this.arrangeTitle;
    this.syncHudHeight(); // after the buttons shown / hidden above (they change the wrapping)
    this.el.classList.toggle('read-only', ro);
    this.el.classList.toggle('locked', !!lock);
    this.renderLock(lock);
    // The empty-state card is centred below the lock bar (on a phone it is over 100 px tall, #136).
    const lockH = `${lock ? this.lockEl.offsetHeight + 12 : 0}px`;
    if (this.el.style.getPropertyValue('--cv-lock-h') !== lockH) this.el.style.setProperty('--cv-lock-h', lockH);
    if (lock) this.hintEl.hidden = true;
    const state = emptyState(d.beats.length, d.beats.filter((b) => this.host.cardVisible(b)).length);
    // Hidden by the status filter (#525): cards in the shown lanes, none with the status.
    const byStatus = state === 'filtered' && this.host.statusFiltered() && d.beats.some((b) => this.host.laneVisible(b.laneId));
    this.emptyEl.hidden = state === 'none';
    const key = `${state}:${byStatus}:${ro}:${!!lock}`;
    if (byStatus && this.emptyEl.dataset.key !== key) {
      this.emptyEl.dataset.key = key;
      const all = btn('btn primary cv-empty-btn', 'Zobrazit všechny stavy', 'Zrušit filtr stavu');
      all.addEventListener('click', () => this.host.showAllStatuses());
      this.emptyEl.replaceChildren(h('p', 'cv-empty-title', 'Filtr stavu skrývá všechny kartičky.'), h('p', 'cv-empty-text', 'Žádná kartička zatím nemá vybraný stav.'), all);
    } else if (state === 'filtered' && !byStatus && this.emptyEl.dataset.key !== key) {
      // Cards exist, the lane filter hides them all: say so (never „empty“).
      this.emptyEl.dataset.key = key;
      const all = btn('btn primary cv-empty-btn', 'Zobrazit všechny linky', 'Zrušit filtr linek');
      all.addEventListener('click', () => this.host.showAllLanes());
      this.emptyEl.replaceChildren(h('p', 'cv-empty-title', 'Filtr linek skrývá všechny kartičky.'), h('p', 'cv-empty-text', 'Ve vybrané lince zatím nic není.'), all);
    } else if (state === 'empty' && this.emptyEl.dataset.key !== key) {
      this.emptyEl.dataset.key = key;
      this.emptyEl.replaceChildren(h('p', 'cv-empty-title', ro ? 'Beat Board je prázdný.' : 'Beat Board je zatím prázdný.'));
      // Locked: no card at a place – „+ Beat“ on the timeline still makes one (laid out automatically).
      if (lock) this.emptyEl.append(h('p', 'cv-empty-text', 'Kartičku teď přidáte tlačítkem „+ Beat“ na časové ose.'));
      // The buttons: none when read-only or locked (emptyActions, D-068 / D-099).
      const acts = emptyActions({ state, readOnly: ro, locked: !!lock });
      if (acts.length) {
        const row = h('div', 'cv-empty-actions');
        if (acts.includes('create')) {
          const make = btn('btn primary cv-empty-btn', 'Vytvořit kartičku', 'Vytvořit první kartičku');
          make.addEventListener('click', () => this.createInView());
          row.append(make);
        }
        if (acts.includes('templates')) {
          // The same menu as „Struktura ▾“ (D-099); after a template the button is gone – focus to the canvas.
          const tpl = btn('btn cv-empty-btn', 'Začít ze šablony…', 'Šablony struktury (tři akty, Save the Cat, Hrdinova cesta, videohra)');
          menuButton(tpl);
          tpl.addEventListener('click', () => this.host.showTemplates(tpl, this.el));
          row.append(tpl);
        }
        this.emptyEl.append(h('p', 'cv-empty-text', 'Přidejte první kartičku, nebo začněte ze šablony struktury. Dvojklikem do plochy vytvoříte kartičku přímo na místě.'), row);
      }
    }
    this.el.setAttribute('aria-label', `Plátno příběhu, ${d.beats.length} ${d.beats.length === 1 ? 'kartička' : d.beats.length >= 2 && d.beats.length <= 4 ? 'kartičky' : 'kartiček'}`);
  }

  // ------------------------------------------------------------------ rendering

  private vp(): ViewState {
    return this.host.data().view.canvas ?? { x: 132, y: 32, zoom: 1 };
  }

  /** Local view only: never an edit of the project (no save, no sync). */
  private setVp(vp: ViewState) {
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, vp.zoom));
    this.host.data().view.canvas = { x: vp.x, y: vp.y, zoom: z };
    this.applyViewport();
    // A move / lasso is anchored in the world: the pointer stays, the cards / the lasso follow (C2).
    if (this.g.moving && this.lastSample && !this.replaying) {
      this.replaying = true;
      try {
        this.run(this.g.pointerMove(this.lastSample, this.env()));
      } finally {
        this.replaying = false;
      }
    }
  }

  private size() {
    return { w: this.el.clientWidth || 900, h: this.el.clientHeight || 600 };
  }

  private applyViewport() {
    const vp = this.vp();
    this.world.style.transform = `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})`;
    this.el.dataset.lod = vp.zoom >= 0.6 ? '0' : vp.zoom >= 0.3 ? '1' : '2';
    const pct = `${Math.round(vp.zoom * 100)} %`;
    this.zoomLabel.textContent = pct;
    // The name starts with the visible value and says what it does (WCAG 2.5.3 + 4.1.2, #130).
    this.zoomLabel.setAttribute('aria-label', `${pct} – skutečná velikost`);
    this.el.style.setProperty('--cv-dot', `${24 * vp.zoom}px`);
    this.el.style.backgroundPosition = `${vp.x}px ${vp.y}px`;
    this.renderRulers(vp);
    // Cull again only after a real pan / zoom (half the margin, or 10 % zoom).
    const c = this.culledAt;
    if (!c || Math.abs(c.x - vp.x) > MARGIN / 2 || Math.abs(c.y - vp.y) > MARGIN / 2 || Math.abs(c.zoom - vp.zoom) / c.zoom > 0.1) {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => this.lay && this.renderCards(this.lay, this.vp()));
    }
  }

  private renderBands(l: Layout) {
    const height = l.lanes.reduce((s, x) => s + x.size, 0);
    const width = l.acts.length ? l.acts[l.acts.length - 1].at + l.acts[l.acts.length - 1].size : 0;
    const sig = JSON.stringify([l.acts.map((a) => [a.at, a.size, a.color]), l.lanes.map((x) => [x.at, x.size, this.host.laneVisible(x.id)])]);
    if (sig === this.bandsSig) return;
    this.bandsSig = sig;
    const out: HTMLElement[] = [];
    for (const a of l.acts) {
      const band = h('div', 'cv-band' + (a.index % 2 ? ' odd' : ''));
      band.style.cssText = `left:${a.at}px;width:${a.size}px;height:${height}px;--c:${a.color}`;
      out.push(band);
    }
    for (const lane of l.lanes) {
      const line = h('div', 'cv-laneline' + (this.host.laneVisible(lane.id) ? '' : ' dim'));
      line.style.cssText = `top:${lane.at}px;height:${lane.size}px;width:${width}px;--c:${lane.color}`;
      out.push(line);
    }
    this.bandsEl.replaceChildren(...out);
  }

  private renderRulers(vp: ViewState) {
    const l = this.lay;
    if (!l) return;
    // Labels stick to the visible edge of the ruler, so a band that starts off-screen keeps its name.
    const rw = this.rulerLeft.offsetWidth || 132;
    const rh = this.rulerTop.offsetHeight || 32;
    const top: HTMLElement[] = [];
    for (const a of l.acts) {
      const x0 = a.at * vp.zoom + vp.x;
      const x = Math.max(x0, rw);
      const w = x0 + a.size * vp.zoom - x;
      if (w <= 0) continue;
      const r = actRanges(this.host.data())[a.index];
      const lab = h('div', 'cv-rlabel');
      lab.style.cssText = `left:${x}px;width:${w}px;--c:${a.color}`;
      lab.append(h('strong', '', a.name));
      // The act's assignment and status (#348, D-174) as on the timeline's bar (#525).
      const act = this.host.data().acts[a.index];
      const chips = act ? this.host.actChips(act.id) : null;
      if (chips) lab.append(' ', chips);
      lab.append(h('span', 'muted', r ? ` ${fmtMin(r.start)}–${fmtMin(r.end)} min` : ''));
      top.push(lab);
    }
    this.rulerTop.replaceChildren(...top);
    const left: HTMLElement[] = [];
    for (const lane of l.lanes) {
      const y0 = lane.at * vp.zoom + vp.y;
      const y = Math.max(y0, rh);
      const hh = y0 + lane.size * vp.zoom - y;
      if (hh <= 0) continue;
      const lab = h('div', 'cv-rlabel' + (this.host.laneVisible(lane.id) ? '' : ' dim'));
      lab.style.cssText = `top:${y}px;height:${hh}px;--c:${lane.color}`;
      lab.dataset.lane = lane.id;
      lab.title = laneTitle(lane.name || 'Linka', this.host.laneVisible(lane.id));
      lab.append(h('strong', '', lane.name));
      left.push(lab);
    }
    this.rulerLeft.replaceChildren(...left);
  }

  private visibleBeat(id: string): boolean {
    const b = this.host.data().beats.find((x) => x.id === id);
    return !!b && this.host.cardVisible(b);
  }

  private renderCards(l: Layout, vp: ViewState) {
    const d = this.host.data();
    const { w, h: hh } = this.size();
    this.culledAt = { ...vp };
    const visible = visibleIds(l, vp, w, hh, MARGIN);
    // Cards being moved stay rendered wherever their start is (the view may have scrolled far, C2).
    for (const id of this.moving?.ids ?? []) visible.add(id);
    const sel = this.host.selection();
    const byId = new Map(d.beats.map((b) => [b.id, b]));
    const sceneLabel = new Map(this.host.scenes().map((s) => [s.id, s.label]));
    const focusId = [...sel].pop() ?? (d.beats.length ? d.beats[0].id : '');
    const hl = this.host.highlight();
    // Only the cards in view are rendered: the reader gets the place in the whole story (D-099).
    const pos = storyPositions(d, (id) => {
      const b = byId.get(id);
      return !!b && this.host.cardVisible(b);
    });
    for (const [id, node] of this.cards) {
      if (!visible.has(id) || !byId.has(id) || !this.host.cardVisible(byId.get(id)!)) {
        // A focused card scrolled out of view: the keyboard stays with the canvas.
        if (node.el.contains(document.activeElement)) this.el.focus({ preventScroll: true });
        node.el.remove();
        this.cards.delete(id);
      }
    }
    for (const id of visible) {
      const b = byId.get(id);
      if (!b || !this.host.cardVisible(b)) continue;
      const p = l.pos.get(id)!;
      const t = cardTypeOf(d, id);
      const lane = d.lanes.find((x) => x.id === b.laneId);
      const scene = sceneLabelOf(d, b, sceneLabel) || undefined; // „Sc. 3, 5“ (D-112)
      // The handle to draw a link from: on the one selected card, when links may be changed (D-111).
      const handle = sel.size === 1 && sel.has(id) && !this.frozen();
      // The reason is in the signature: switching the highlight updates the tooltip too.
      const note = hl && !hl.ids.has(id) ? this.host.dimNote(id) : '';
      const dim = !!note;
      const tagSig = this.host.tagSig(id);
      const sig = JSON.stringify([note, b.title, (this.host.readText?.(b.text) ?? b.text).slice(0, 240), beatColor(d, b), t, lane?.name, scene, b.comments.length, b.image ? b.image.length : 0, sel.has(id), l.auto.has(id), handle, tagSig]);
      let node = this.cards.get(id);
      if (!node) {
        const el = h('article', 'cv-card');
        el.dataset.id = id;
        el.setAttribute('role', 'option');
        node = { el, sig: '' };
        this.cards.set(id, node);
        this.cardsEl.append(el);
      }
      const el = node.el;
      // A card being dragged keeps its preview position (a re-render must not make it jump back).
      if (this.moving?.ids.includes(id)) this.placeMoved(id, el, p, this.moving);
      else if (!el.classList.contains('dragging')) el.style.transform = `translate(${p.x}px, ${p.y}px)`;
      el.tabIndex = id === focusId ? 0 : -1;
      el.setAttribute('aria-posinset', String(pos.get(id) ?? 0));
      el.setAttribute('aria-setsize', String(pos.size));
      if (node.sig === sig) continue;
      node.sig = sig;
      el.dataset.type = t;
      el.classList.toggle('selected', sel.has(id));
      el.classList.toggle('auto', l.auto.has(id));
      // Dimmed by the highlight (#165 / #166): opacity and no colour – the card stays selectable.
      el.classList.toggle('dim', dim);
      if (dim) {
        el.setAttribute('aria-description', 'mimo zvýraznění');
        el.title = note;
      } else {
        el.removeAttribute('aria-description');
        el.removeAttribute('title');
      }
      el.setAttribute('aria-selected', String(sel.has(id)));
      const act = d.acts[actIndexAt(d, b.start)];
      const tags = this.host.tagsText(id);
      el.setAttribute('aria-label', `${CARD_TYPE_LABELS[t]}: ${b.title || 'Bez názvu'}, linka ${lane?.name || 'Linka'}${tags ? `, ${tags}` : ''}, ${act?.name || 'akt'}${b.comments.length ? `, ${plural(b.comments.length, 'komentář', 'komentáře', 'komentářů')}` : ''}`);
      el.style.setProperty('--c', beatColor(d, b));
      const head = h('div', 'cv-card-head');
      head.append(typeIcon(t), h('strong', 'cv-card-title' + (b.title ? '' : ' untitled'), b.title || 'Bez názvu'));
      const parts: HTMLElement[] = [head];
      if (b.text) parts.push(this.host.cardText ? this.host.cardText(b.text) : h('p', 'cv-card-text', b.text));
      const marks = this.host.tagMarks(id);
      if (marks) parts.push(marks);
      const foot = h('div', 'cv-card-foot');
      const chip = h('span', 'ab-lane', lane?.name || 'Linka');
      chip.style.setProperty('--c', lane?.color ?? beatColor(d, b));
      foot.append(chip);
      if (scene) foot.append(h('span', 'ab-scene', scene));
      if (b.comments.length) foot.append(h('span', 'cv-badge', `💬 ${b.comments.length}`));
      if (b.image) {
        const img = h('img', 'cv-card-img');
        img.src = b.image;
        img.alt = '';
        img.draggable = false;
        img.loading = 'lazy';
        foot.append(img);
      }
      parts.push(foot);
      if (handle) {
        // Pointer only (the keyboard adds links in the inspector): out of the Tab order and the reader's way.
        const hd = h('span', 'cv-link-handle');
        hd.setAttribute('aria-hidden', 'true');
        hd.title = 'Táhněte na jinou kartičku = vazba (klepnutím vyberete kartičku)';
        parts.push(hd);
      }
      el.replaceChildren(...parts);
    }
  }

  /** Box of a card as drawn now (a card being moved: at its preview place). */
  private boxOfCard(l: Layout, id: string): Box | null {
    const p = l.pos.get(id);
    if (!p) return null;
    const m = this.moving;
    if (m && m.ids.includes(id)) {
      const s = (v: number) => (m.free ? Math.round(v) : snapTo(v));
      return { x: s(p.x + m.dx), y: s(p.y + m.dy), w: CARD_W, h: CARD_H };
    }
    return { x: p.x, y: p.y, w: CARD_W, h: CARD_H };
  }

  /** The causal links (D-111): cause -> effect solid with an arrow, setup -> payoff dashed with a diamond, an open setup a stub with „?“. */
  private renderLinks(l: Layout | null = this.lay) {
    if (!l) return;
    const d = this.host.data();
    const svg = (tag: string, attrs: Record<string, string>, text?: string) => {
      const e = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      if (text !== undefined) e.textContent = text;
      return e;
    };
    const defs = svg('defs', {});
    const arrow = svg('marker', { id: 'cv-mk-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '9', markerHeight: '9', orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' });
    arrow.append(svg('path', { d: 'M0 0L10 5L0 10z', class: 'cv-mk' }));
    const diamond = svg('marker', { id: 'cv-mk-diamond', viewBox: '0 0 12 12', refX: '11', refY: '6', markerWidth: '12', markerHeight: '12', orient: 'auto', markerUnits: 'userSpaceOnUse' });
    diamond.append(svg('path', { d: 'M0 6L6 1L12 6L6 11z', class: 'cv-mk' }));
    // Markers lie in <defs> (not in a link's group): the highlighted links have their own (#166).
    const arrowHl = arrow.cloneNode(true) as SVGElement;
    arrowHl.setAttribute('id', 'cv-mk-arrow-hl');
    arrowHl.firstElementChild!.setAttribute('class', 'cv-mk hl');
    const diamondHl = diamond.cloneNode(true) as SVGElement;
    diamondHl.setAttribute('id', 'cv-mk-diamond-hl');
    diamondHl.firstElementChild!.setAttribute('class', 'cv-mk hl');
    defs.append(arrow, diamond, arrowHl, diamondHl);
    const out: SVGElement[] = [defs];
    const byId = new Map(d.beats.map((b) => [b.id, b]));
    const shown = (id: string) => {
      const b = byId.get(id);
      return !!b && this.host.cardVisible(b);
    };
    let selFound = false;
    // With a chronology (D-119) the warning compares the order things happen in – computed once.
    const ranks = hasChrono(d) ? chronoRanks(d) : null;
    const where = ranks ? 'v ději' : 'na časové ose';
    const hl = this.host.highlight();
    for (const k of shownLinks(d)) {
      if (!shown(k.from) || (k.to !== undefined && !shown(k.to))) continue;
      const a = this.boxOfCard(l, k.from);
      const b = k.to !== undefined ? this.boxOfCard(l, k.to) : null;
      if (!a || (k.to !== undefined && !b)) continue;
      const ln = linkLine(a, b);
      const warn = timeConflict(d, k, ranks);
      if (k.id === this.selLink) selFound = true;
      const g = svg('g', { class: `cv-link ${k.kind}${k.to === undefined ? ' open' : ''}${warn ? ' warn' : ''}${k.id === this.selLink ? ' selected' : ''}${hl ? (hl.links.has(k.id) ? ' hl' : ' dim') : ''}`, 'data-link': k.id });
      const dAttr = `M${ln.x1} ${ln.y1}L${ln.x2} ${ln.y2}`;
      g.append(svg('path', { d: dAttr, class: 'cv-link-hit' }));
      const line = svg('path', { d: dAttr, class: 'cv-link-line' });
      if (k.to !== undefined) line.setAttribute('marker-end', `url(#${k.kind === 'setup' ? 'cv-mk-diamond' : 'cv-mk-arrow'}${hl?.links.has(k.id) ? '-hl' : ''})`);
      g.append(line);
      const mx = (ln.x1 + ln.x2) / 2;
      const my = (ln.y1 + ln.y2) / 2;
      if (k.to === undefined) g.append(svg('text', { x: String(ln.x2 + 6), y: String(ln.y2 + 5), class: 'cv-link-q' }, '?'));
      if (warn) {
        g.append(svg('circle', { cx: String(mx), cy: String(my), r: '9', class: 'cv-link-warn-dot' }));
        g.append(svg('text', { x: String(mx), y: String(my + 4), class: 'cv-link-warn' }, '!'));
      }
      if (k.label) g.append(svg('text', { x: String(mx), y: String(my - (warn ? 14 : 6)), class: 'cv-link-label' }, k.label));
      const title = svg('title', {}, `${LINK_KIND_LABELS[k.kind]}${k.label ? `: ${k.label}` : ''}${warn ? ` (${where} obráceně)` : ''}`);
      g.append(title);
      out.push(g);
    }
    if (this.selLink && !selFound) this.selLink = null; // removed meanwhile (also by a colleague)
    out.push(svg('path', { class: 'cv-link-temp', d: '' }));
    this.linksEl.replaceChildren(...out);
  }

  // ------------------------------------------------------------------ causal links (D-111)

  /** A change of links: like a move, through the host (undo, save, the canvas lock). */
  private linkEdit(fn: () => boolean | string | null | void, said?: string, failed = 'Vazba už neexistuje nebo by tím vznikla podruhé.') {
    if (this.frozen()) {
      if (!this.host.readOnly()) this.host.lockedAttempt();
      return;
    }
    let ok: unknown = true;
    this.host.mutate(() => {
      ok = fn();
    });
    if (ok === false || ok === null) this.say(failed);
    else if (said) this.say(said);
  }

  private selectLink(id: string | null) {
    if (this.selLink === id) return;
    this.selLink = id;
    this.renderLinks();
  }

  /** Ends drawing a link / picking its card (Esc, a press elsewhere, done). */
  private endLinking(said?: string) {
    this.linking = null;
    this.pick = null;
    this.el.classList.remove('is-linking', 'is-picking');
    const temp = this.linksEl.querySelector('.cv-link-temp');
    temp?.setAttribute('d', '');
    if (this.hintEl.dataset.pick) {
      this.hintEl.hidden = true;
      delete this.hintEl.dataset.pick;
    }
    if (said) this.say(said);
  }

  /** „Propojit s…“: the next card tapped / clicked is the other end. */
  private startPick(from: string, link?: string) {
    if (this.frozen()) return this.host.lockedAttempt();
    this.endLinking();
    this.pick = { from, link };
    this.el.classList.add('is-picking');
    const text = link ? 'Klepněte na kartičku, která přípravu vyplácí.' : 'Klepněte na kartičku, se kterou ji chcete propojit.';
    // A way out also without Esc (touch); the canvas can still be panned / zoomed meanwhile.
    const cancel = btn('btn cv-hint-cancel', 'Zrušit', 'Zrušit propojení (Esc)');
    cancel.addEventListener('click', () => this.endLinking('Propojení zrušeno.'));
    this.hintEl.replaceChildren(h('span', '', text + ' '), cancel);
    this.hintEl.dataset.pick = '1';
    this.hintEl.hidden = false;
    this.say(text);
  }

  /** Menu of the kinds of a new link from `from` to `to` (none = only an open setup), at canvas point (x, y). */
  private kindMenu(from: string, to: string | undefined, x: number, y: number) {
    const r = this.el.getBoundingClientRect();
    const items: MenuItem[] = (to === undefined ? (['setup'] as LinkKind[]) : LINK_KINDS).map((k) => ({
      label: to === undefined ? 'Příprava (zatím bez vyplacení)' : LINK_KIND_LABELS[k],
      action: () => this.linkEdit(() => addLink(this.host.data(), from, to, k), 'Vazba vytvořena.', 'Taková vazba už existuje (nebo kartička mezitím zmizela).'),
    }));
    showContextMenu(r.left + x, r.top + y, items, { fallbackFocus: this.el, label: 'Druh vazby' });
  }

  /** Menu of a link: kind, label, direction, payoff, delete. */
  private linkMenu(id: string, x: number, y: number) {
    const d = this.host.data();
    const k = shownLinks(d).find((v) => v.id === id);
    if (!k) return;
    const frozen = this.frozen();
    const r = this.el.getBoundingClientRect();
    const items: MenuItem[] = LINK_KINDS.map((kind) => ({
      label: `${k.kind === kind ? '✓ ' : ''}${LINK_KIND_LABELS[kind]}`,
      disabled: frozen || (kind === 'cause' && k.to === undefined),
      action: () => this.linkEdit(() => setLinkKind(this.host.data(), id, kind)),
    }));
    items.push({ separator: true, label: '' });
    items.push({ label: 'Popisek…', disabled: frozen, action: () => this.host.focusLink(id) });
    if (k.to === undefined) items.push({ label: 'Propojit s vyplacením…', disabled: frozen, action: () => this.startPick(k.from, id) });
    else items.push({ label: 'Otočit směr', disabled: frozen, action: () => this.linkEdit(() => reverseLink(this.host.data(), id)) });
    items.push({ label: 'Smazat vazbu', hint: 'Delete', danger: true, disabled: frozen, action: () => this.linkEdit(() => removeLink(this.host.data(), id), 'Vazba smazána.') });
    showContextMenu(r.left + x, r.top + y, items, { fallbackFocus: this.el, label: 'Vazba' });
  }

  /** A click on a link (select + its menu), or on the card picked as the other end of a new link. */
  private onLinkClick(e: MouseEvent) {
    if (performance.now() < this.skipClickUntil) return;
    const t = e.target as Element;
    const p = this.local(e);
    if (this.pick) {
      const { from, link } = this.pick;
      const hit = this.hitAt(t);
      // Only a card is picked; a press elsewhere pans / zooms (the hint's „Zrušit“ or Esc cancels).
      if (!hit) return;
      this.endLinking();
      if (hit === from) return this.say('Propojení zrušeno.');
      if (link) this.linkEdit(() => setLinkTarget(this.host.data(), link, hit), 'Příprava propojena s vyplacením.');
      else this.kindMenu(from, hit, p.x, p.y);
      return;
    }
    const g = t.closest?.('[data-link]');
    if (!g) return;
    const id = g.getAttribute('data-link')!;
    this.selectLink(id);
    this.linkMenu(id, p.x, p.y);
  }

  /** Drawing a link from the handle: the line follows the pointer; released on a card = its kinds. */
  private linkMove(e: PointerEvent, kind: 'move' | 'up') {
    const k = this.linking!;
    const p = this.local(e);
    if (Math.hypot(p.x - k.x0, p.y - k.y0) > 6) k.moved = true;
    const l = this.lay;
    const a = l && this.boxOfCard(l, k.from);
    if (kind === 'move') {
      if (!a || !k.moved) return;
      const w = toWorld(this.vp(), p);
      const ln = linkLine(a, { x: w.x, y: w.y, w: 0, h: 0 });
      this.linksEl.querySelector('.cv-link-temp')?.setAttribute('d', `M${ln.x1} ${ln.y1}L${w.x} ${w.y}`);
      return;
    }
    try {
      this.el.releasePointerCapture(e.pointerId);
    } catch {
      // not captured
    }
    const from = k.from;
    this.skipClickUntil = performance.now() + 400;
    if (!k.moved) {
      // A tap on the handle: pick the other card by tapping it (touch, a shaky hand).
      this.endLinking();
      this.startPick(from);
      return;
    }
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const hit = under && this.el.contains(under) ? this.hitAt(under) : null;
    this.endLinking();
    if (hit === from) return this.say('Propojení zrušeno.');
    this.kindMenu(from, hit ?? undefined, p.x, p.y);
  }

  // ------------------------------------------------------------------ input

  private local(e: { clientX: number; clientY: number }) {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private hitAt(target: EventTarget | null): string | null {
    return (target as HTMLElement | null)?.closest<HTMLElement>('.cv-card')?.dataset.id ?? null;
  }

  private sample(e: PointerEvent): PointerSample {
    const p = this.local(e);
    const kind: PointerKind = e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : 'mouse';
    return { id: e.pointerId, kind, x: p.x, y: p.y, t: e.timeStamp, button: e.button, shift: e.shiftKey, mod: e.ctrlKey || e.metaKey, alt: e.altKey };
  }

  private env(): GestureEnv {
    return { readOnly: this.frozen(), spaceHeld: this.spaceHeld, selectMode: this.selectMode, selected: this.host.selection(), vp: this.vp(), area: this.area(), holes: this.holes() };
  }

  /** The visible canvas without its rulers (the edge zone of auto-scroll starts there). */
  private area() {
    // The edge zone at the bottom starts above the bottom sheet (D-068) – and above the floating
    // controls when no room is left beside them (a narrow window, D-099).
    const a = { left: this.rulerLeft.offsetWidth, top: this.rulerTop.offsetHeight, right: this.el.clientWidth, bottom: this.el.clientHeight - this.sheetPx };
    return { ...a, bottom: edgeBottom(a, this.boxOf(this.hud)) };
  }

  /** Floating panels over the canvas: no auto-scroll over them (D-099). Hidden ones are empty. */
  private holes(): Rect[] {
    return [this.hud, this.helpEl, this.lockEl].map((x) => this.boxOf(x)).filter((r): r is Rect => !!r);
  }

  /** An element's box in canvas px; null when it is not shown. */
  private boxOf(x: HTMLElement): Rect | null {
    if (x.hidden || !x.isConnected) return null;
    const r = x.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const o = this.el.getBoundingClientRect();
    return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height };
  }

  /** Auto-scroll (C2): the view moves while a move / lasso is held near the edge; the gesture follows. */
  private autoscroll(vx: number, vy: number) {
    this.scrollV = { vx, vy };
    if (!vx && !vy) {
      cancelAnimationFrame(this.scrollFrame);
      this.scrollFrame = 0;
      return;
    }
    if (this.scrollFrame) return;
    this.scrollAt = performance.now();
    const tick = (now: number) => {
      this.scrollFrame = 0;
      const { vx: sx, vy: sy } = this.scrollV;
      const s = this.lastSample;
      if ((!sx && !sy) || !s || !this.g.busy || !this.shown) return;
      const dt = Math.min(0.05, Math.max(0, (now - this.scrollAt) / 1000));
      this.scrollAt = now;
      // The pointer stays where it is: the moved cards / the lasso follow the view (setVp replays it).
      this.setVp(panBy(this.vp(), -sx * dt, -sy * dt));
      if (this.scrollV.vx || this.scrollV.vy) this.scrollFrame = requestAnimationFrame(tick);
    };
    this.scrollFrame = requestAnimationFrame(tick);
  }

  /** The help panel (D-068): non-modal, next to the controls; Esc / a click elsewhere closes it. */
  private buildHelp(): HTMLElement {
    const el = h('div', 'cv-help');
    el.id = 'cv-help';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Ovládání plátna');
    el.hidden = true;
    const head = h('div', 'cv-help-head');
    const close = btn('btn icon', '×', 'Zavřít nápovědu');
    close.addEventListener('click', () => this.toggleHelp(false));
    head.append(h('h3', '', 'Ovládání plátna'), close);
    const group = (title: string, rows: string[]) => {
      const s = h('section', 'cv-help-sec');
      s.append(h('h4', '', title));
      const ul = h('ul', '');
      for (const r of rows) ul.append(h('li', '', r));
      s.append(ul);
      return s;
    };
    el.append(
      head,
      group('Myš', ['Tažení prázdné plochy = výběr lasem', 'Kolečko = posun, Ctrl + kolečko = přiblížení', 'Mezerník + tažení nebo prostřední tlačítko = posun', 'Dvojklik do plochy = nová kartička', 'Pravé tlačítko = menu', 'Alt při přesunu vypne přichycení k mřížce']),
      group('Dotyk', ['Prst na kartičce = přesun, na ploše = posun', 'Dva prsty = posun a přiblížení', 'Dvojité klepnutí do plochy = nová kartička', 'Dlouhý stisk = výběr a menu', '„Vybrat“ = výběr lasem prstem (Esc vypne)']),
      group('Pero', ['Jako myš; dlouhý stisk otevře menu', 'Dlaň u pera se nepočítá']),
      group('Klávesy', ['1 / 2 / 3 = typ kartičky', 'H / Shift+H = hodnota příběhu (+ − ±)', 'Shift+1 = zobrazit vše, Shift+0 = 100 %', 'Ctrl+= / Ctrl+− = přiblížit / oddálit', 'Šipky = posun vybraných (se Shiftem víc, s Alt bez přichycení)', 'Tab = další kartička, Enter = upravit, Delete = smazat', 'Ctrl+Enter nebo Shift+F10 = menu kartičky', 'Esc = zrušit výběr']),
      group('Vazby', [
        'Tažení z úchytu vybrané kartičky na jinou kartičku = nová vazba',
        'Klepnutí na úchyt a pak na kartičku = vazba prstem',
        'Klepnutí na šipku = menu (druh, popisek, směr, smazání)',
        'Plná šipka = příčina → následek; čárkovaná s kosočtvercem = příprava → vyplacení; „?“ = příprava bez vyplacení; „!“ = na časové ose (nebo v ději, když je chronologie) obráceně',
      ]),
      group('Šablony struktury', ['Struktura ▾ v liště nad plátnem: tři akty, Save the Cat, Hrdinova cesta, videohra', 'Na prázdném plátně také tlačítko „Začít ze šablony…“']),
      h('p', 'muted small', 'Táhnete-li kartičku nebo laso k okraji plochy, plátno se samo posune; během tažení posouvá plochu i kolečko.'),
    );
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.toggleHelp(false);
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!el.hidden && !el.contains(e.target as Node) && !this.helpBtn.contains(e.target as Node)) this.toggleHelp(false, false);
    });
    return el;
  }

  /** Help open / closed; closed with the keyboard: the focus back on „?“. */
  /**
   * The help panel sits above the controls, which wrap into two rows in a narrow window (#129): their
   * real height as --cv-hud-h. Hidden controls (sheet at 85 %) keep the last real one.
   */
  private syncHudHeight() {
    const px = this.hud.offsetHeight;
    if (!px) return;
    const v = `${px}px`;
    if (this.el.style.getPropertyValue('--cv-hud-h') !== v) this.el.style.setProperty('--cv-hud-h', v);
  }

  private toggleHelp(open = this.helpEl.hidden, refocus = true) {
    if (open) this.syncHudHeight(); // the controls may have rewrapped since the last render
    this.helpEl.hidden = !open;
    this.helpBtn.setAttribute('aria-expanded', String(open));
    if (open) this.helpEl.querySelector<HTMLElement>('.btn.icon')?.focus();
    // Back to „?“ – or to „Více ▾“ on a phone, where „?“ is not shown (#136).
    else if (refocus && this.helpEl.contains(document.activeElement)) (this.helpBtn.getClientRects().length ? this.helpBtn : this.moreBtn).focus();
  }

  /** „Více ▾“ (#136): the controls that do not fit on a phone, as a menu of the button. */
  private showMore() {
    const r = this.moreBtn.getBoundingClientRect();
    const ro = this.host.readOnly();
    const items = moreItems({ readOnly: ro, locked: !ro && !!this.host.canvasLock() }).map(
      (it): MenuItem =>
        it.id === 'arrange'
          ? { label: 'Uspořádat', disabled: it.disabled, action: () => this.arrangeCards() }
          : { label: 'Nápověda k ovládání plátna', action: () => this.toggleHelp(true) },
    );
    showContextMenu(r.left, r.bottom + 4, items, { opener: this.moreBtn });
  }

  /** „Vytvořit kartičku“ (empty canvas): a card in the middle of what is visible, then edited (D-068). */
  private createInView() {
    if (this.frozen()) return;
    const { w } = this.size();
    const at = toWorld(this.vp(), { x: w / 2, y: this.viewH() / 2 });
    let made = '';
    this.host.mutate((d) => {
      made = newCardAt(d, at, this.laneUnder(d, at)).id;
    });
    if (made) this.host.select([made], 'replace');
    this.host.focusInspector();
  }

  /** „Vybrat“ on / off: stays on until turned off again or Esc (D-061). */
  private setSelectMode(on: boolean) {
    if (on && !this.selectMode) this.selectAsked = false;
    if (!on) dismissSelectLeave();
    this.selectMode = on;
    this.selectBtn.setAttribute('aria-pressed', String(on));
    this.el.classList.toggle('select-mode', on);
    this.say(on ? 'Výběr zapnutý: tažením po ploše vyberete kartičky, klepnutím je přidáte.' : 'Výběr vypnutý.');
  }

  private onDown(e: PointerEvent) {
    const t = e.target as HTMLElement;
    const name = t.closest<HTMLElement>('.cv-ruler-left .cv-rlabel');
    this.hideLaneTip(); // any press – the controls too
    // The empty-state card takes its own presses (over the controls on a very low canvas, D-102).
    if (t.closest('.cv-hud, .cv-help, .cv-empty, .cv-lock-btn') || (!name && t.closest('.cv-ruler'))) return;
    // Causal links (D-111): picking the other card and a press on a link are clicks (onLinkClick), no gesture.
    if (t.closest('.cv-hint')) return;
    if (this.pick && !this.g.active && t.closest('.cv-card')) return;
    if (t.closest('[data-link]') && !this.g.active && e.button === 0) return;
    if (this.selLink) this.selectLink(null);
    if (t.closest('.cv-link-handle') && !this.g.active && e.button === 0 && !this.frozen()) {
      const id = this.hitAt(t);
      if (!id) return;
      e.preventDefault();
      const p = this.local(e);
      this.linking = { from: id, pointer: e.pointerId, x0: p.x, y0: p.y, moved: false };
      this.el.classList.add('is-linking');
      try {
        this.el.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events (tests) have no active pointer.
      }
      return;
    }
    if (!this.pick) this.hintEl.hidden = true;
    // A gesture on a lane name runs as on the canvas (drags pan / lasso); its tap / long press is the lane's.
    // A pen's barrel button counts as a right click: the canvas menu (D-102).
    if (!this.g.active) {
      this.downLane = name?.dataset.lane ?? null;
      this.downKind = laneGestureKind(e.button, e.pointerType);
    }
    if (e.pointerType === 'mouse' && e.button === 2) return; // context menu comes from the DOM event
    this.downAt = performance.now();
    // Never a pointer position of an earlier gesture (D-099) – but a second pointer (a palm next to the
    // pen, another button) must not take it from the running move / lasso.
    if (!this.g.busy) this.lastSample = null;
    this.el.focus({ preventScroll: true });
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic events (tests) have no active pointer: capture is optional.
    }
    if (e.button === 1) e.preventDefault(); // no auto-scroll with the middle button
    this.run(this.g.pointerDown(this.sample(e), this.hitAt(t), this.env()));
  }

  private onPointer(e: PointerEvent, kind: 'move' | 'up') {
    if (this.linking && this.linking.pointer === e.pointerId) return this.linkMove(e, kind);
    const sample = this.sample(e);
    if (kind === 'move' && this.g.drives(e.pointerId)) this.lastSample = sample;
    const out = kind === 'move' ? this.g.pointerMove(sample, this.env()) : this.g.pointerUp(sample, this.env());
    // The move that starts a move / lasso is its first sample too (a wheel / auto-scroll right after it).
    if (kind === 'move' && this.g.drives(e.pointerId)) this.lastSample = sample;
    this.run(out);
    if (kind === 'up' && !this.g.busy) {
      this.downLane = null; // the gesture is over: later menus (keys, a right click) are the canvas's
      try {
        this.el.releasePointerCapture(e.pointerId);
      } catch {
        // not captured
      }
    }
  }

  private onWheel(e: WheelEvent) {
    this.hideLaneTip(); // the view moves: the name no longer sits by its lane
    // The help panel scrolls itself.
    if ((e.target as HTMLElement).closest('.cv-help')) {
      if (e.ctrlKey || e.metaKey) e.preventDefault(); // never a zoom of the whole page
      return;
    }
    e.preventDefault();
    // During a move / lasso the wheel pans (the cards / the lasso follow, D-099) but never zooms;
    // while panning, pinching or before a press became a move it does nothing.
    if (!this.g.wheelAllowed(e.ctrlKey || e.metaKey)) return;
    const p = this.local(e);
    this.setVp(wheelViewport(this.vp(), { dx: e.deltaX, dy: e.deltaY, mode: e.deltaMode, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, x: p.x, y: p.y }));
  }

  private done(e: KeyboardEvent, f: () => void): true {
    e.preventDefault();
    f();
    return true;
  }

  /** A pointer the system took away: the gesture is cancelled; none left = no lane gesture either. */
  private cancelPointer(id: number) {
    if (this.linking?.pointer === id) this.endLinking();
    this.run(this.g.cancel(id));
    if (!this.g.active) this.downLane = null;
  }

  /** The whole name of a lane by its ruler label, for a few seconds (#138). */
  private showLaneTip(laneId: string, y: number) {
    const lane = this.host.data().lanes.find((l) => l.id === laneId);
    if (!lane) return;
    const name = lane.name || 'Linka';
    this.laneTip.textContent = laneTitle(name, this.host.laneVisible(laneId));
    this.say(this.laneTip.textContent); // the ruler is hidden from screen readers – the name is said
    this.laneTip.style.setProperty('--c', lane.color);
    this.laneTip.hidden = false;
    const h = this.laneTip.offsetHeight;
    this.laneTip.style.top = `${Math.max(4, Math.min(y - h / 2, this.viewH() - h - 4))}px`;
    clearTimeout(this.laneTipTimer);
    this.laneTipTimer = window.setTimeout(() => this.hideLaneTip(), 5000);
  }

  private hideLaneTip() {
    clearTimeout(this.laneTipTimer);
    this.laneTip.hidden = true;
  }

  private say(text: string) {
    this.live.textContent = text;
  }

  /** Positions and types may not be changed: read-only or the canvas locked (D-090 (4)). */
  private frozen(): boolean {
    return this.host.readOnly() || !!this.host.canvasLock();
  }

  /** The bar of the locked canvas (D-090 (4)): drawn again only when its text changes. */
  private renderLock(lock: CanvasLockInfo | null) {
    const was = this.lockEl.dataset.text ?? '';
    const now = lock?.text ?? '';
    if (was === now) return;
    this.lockEl.dataset.text = now;
    this.lockEl.hidden = !lock;
    if (!lock) {
      this.lockEl.replaceChildren();
      // Unlocked: said once (the bar is gone).
      if (was) this.say('Plátno je odemčené.');
      return;
    }
    // Locked: said too – a status region filled while it appears is often not read.
    if (!was) this.say(lock.text);
    this.lockEl.replaceChildren(h('span', 'cv-lock-text', lock.text));
    if (lock.action) {
      const { label, run } = lock.action;
      const b = btn('btn cv-lock-btn', label, label);
      b.addEventListener('click', () => run());
      this.lockEl.append(b);
    }
  }

  /** Carries out what the gesture machine asks for. */
  private run(intents: Intent[]) {
    let ended = false;
    for (const it of intents) {
      const onName = this.downLane ? laneLabelAction(it, this.downKind) : null;
      if (onName === 'select-lane') {
        this.host.selectLane(this.downLane!);
        continue;
      }
      if (onName === 'skip') continue;
      if (onName === 'tip') {
        this.showLaneTip(this.downLane!, it.t === 'menu' ? it.y : 0);
        ended = true;
        continue;
      }
      switch (it.t) {
        case 'select':
          this.host.select(it.ids, it.mode);
          break;
        case 'move-preview': {
          const l = this.lay;
          if (!l) break;
          this.el.classList.add('is-moving');
          this.moving = { ids: it.ids, dx: it.dx, dy: it.dy, free: it.free };
          for (const id of it.ids) {
            const n = this.cards.get(id);
            const p = l.pos.get(id);
            if (n && p) this.placeMoved(id, n.el, p, this.moving);
          }
          this.renderLinks(l); // the links follow the cards
          break;
        }
        case 'move-commit': {
          this.moving = null;
          this.el.classList.remove('is-moving');
          this.cards.forEach((n) => n.el.classList.remove('dragging'));
          const ids = it.ids;
          // The data may have been replaced by collaborators meanwhile: layout of the CURRENT data.
          this.host.mutate((d) => moveCards(d, layout(d), ids, it.dx, it.dy, it.free));
          this.say(`${cardsDone('Přesunut', ids.length)}.`);
          ended = true;
          break;
        }
        case 'move-cancel':
          this.moving = null;
          this.el.classList.remove('is-moving');
          this.cards.forEach((n) => n.el.classList.remove('dragging'));
          ended = true;
          this.render();
          break;
        case 'lasso':
          this.el.classList.toggle('is-lasso', !!it.rect);
          this.lassoEl.hidden = !it.rect;
          if (it.rect) this.lassoEl.style.cssText = `left:${it.rect.x}px;top:${it.rect.y}px;width:${it.rect.w}px;height:${it.rect.h}px`;
          break;
        case 'lasso-commit': {
          const vp = this.vp();
          const a = toWorld(vp, { x: it.rect.x, y: it.rect.y });
          const b = toWorld(vp, { x: it.rect.x + it.rect.w, y: it.rect.y + it.rect.h });
          const ids = idsInRect(this.lay ?? layout(this.host.data()), normRect(a, b), (id) => this.visibleBeat(id));
          this.host.select(ids, it.additive ? 'add' : 'replace');
          this.say(selectedText(this.host.selection().size));
          ended = true;
          break;
        }
        case 'viewport':
          this.setVp(it.vp);
          break;
        case 'menu':
          this.menu(it.x, it.y, it.hit);
          ended = true;
          break;
        case 'create': {
          if (this.frozen()) break;
          const at = toWorld(this.vp(), { x: it.x, y: it.y });
          let made = '';
          this.host.mutate((d) => {
            made = newCardAt(d, at, this.laneUnder(d, at)).id;
          });
          if (made) this.host.select([made], 'replace');
          this.host.focusInspector();
          break;
        }
        case 'open':
          this.host.select([it.id], 'replace');
          this.host.focusInspector();
          break;
        case 'autoscroll':
          this.autoscroll(it.vx, it.vy);
          break;
        case 'timer':
          clearTimeout(this.timer);
          this.timer = window.setTimeout(() => this.run(this.g.timer(performance.now(), this.env())), it.ms);
          break;
      }
    }
    if (ended || !this.g.busy) this.host.gestureEnded();
  }

  private menu(x: number, y: number, hit: string | null) {
    const r = this.el.getBoundingClientRect();
    const ro = this.host.readOnly();
    // Positions and types locked (D-090 (4)); deleting stays.
    const frozen = this.frozen();
    const sel = [...this.host.selection()];
    const items: MenuItem[] = [];
    if (hit) {
      const ids = sel.includes(hit) ? sel : [hit];
      const d = this.host.data();
      for (const [i, t] of CARD_TYPES.entries()) {
        const all = ids.every((id) => cardTypeOf(d, id) === t);
        items.push({ label: `${all ? '✓ ' : ''}${CARD_TYPE_LABELS[t]}`, hint: String(i + 1), disabled: frozen, action: () => this.host.setTypes(ids, t) });
      }
      items.push({ separator: true, label: '' });
      // The lane is a card's text-like property: not locked with the positions (like the inspector).
      items.push(this.host.laneMenu(ids), ...this.host.tagMenus(ids));
      if (ids.length === 1) items.push({ label: 'Upravit v inspektoru', hint: 'Enter', action: () => this.host.focusInspector() });
      if (ids.length === 1) {
        // Causal links (D-111); in the inspector also by the keyboard.
        items.push({ label: 'Propojit s…', disabled: frozen, action: () => this.startPick(hit) });
        items.push({
          label: 'Označit jako přípravu',
          disabled: frozen,
          action: () => this.linkEdit(() => addLink(this.host.data(), hit, undefined, 'setup'), 'Příprava označena – čeká na vyplacení.'),
        });
      }
      if (ids.length > 1) items.push({ label: `Uspořádat ${cardsAcc(ids.length)}`, disabled: frozen, action: () => this.arrangeCards() });
      items.push({ label: ids.length > 1 ? `Smazat ${cardsAcc(ids.length)}` : 'Smazat kartičku', hint: 'Delete', danger: true, disabled: ro, action: () => this.host.deleteBeats(ids) });
    } else {
      const at = toWorld(this.vp(), { x, y });
      for (const t of CARD_TYPES) {
        items.push({
          label: `${t === 'scene' ? 'Nová scéna' : t === 'note' ? 'Nová poznámka' : 'Nový dějový zlom'} zde`,
          disabled: frozen,
          action: () => {
            let made = '';
            this.host.mutate((d) => {
              const b = newCardAt(d, at, this.laneUnder(d, at));
              made = b.id;
              if (t !== 'scene') (d.canvas.type ??= {})[b.id] = t;
            });
            if (made) this.host.select([made], 'replace');
            this.host.focusInspector();
          },
        });
      }
      items.push({ separator: true, label: '' });
      items.push({ label: 'Vybrat vše', hint: 'Ctrl+A', action: () => this.host.select(this.host.data().beats.filter((b) => this.host.cardVisible(b)).map((b) => b.id), 'replace') });
      items.push({ label: 'Zobrazit vše', hint: 'Shift+1', action: () => this.fit() });
    }
    // Back to where the focus was (a card, the canvas); if that card is gone by then (e.g. deleted by
    // a colleague while the menu was open), the canvas.
    showContextMenu(r.left + x, r.top + y, items, { fallbackFocus: this.el });
  }

  /** Lane of a new card at a world point (see laneForPoint). */
  private laneUnder(d: BeatBoardData, at: { x: number; y: number }): string {
    return laneForPoint(layout(d).lanes, at.y, (id) => this.host.laneVisible(id), this.host.laneForNew());
  }
}
