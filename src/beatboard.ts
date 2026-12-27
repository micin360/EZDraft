/**
 * Beat Board – story structure in two views of the same data:
 *
 *  - Časová osa (timeline): acts as bands on top, story lines (lanes) as rows, beats as blocks
 *    with a start and a length; the script's scenes run along the bottom. Drag a beat to move it
 *    (also to another lane), drag its edges to change its length, drag an act's edge to resize the
 *    act; double-click a lane to add a beat; Ctrl+wheel zooms.
 *  - Akty (structure board): one column per act, beat cards in story order; drag cards within and
 *    between acts, "+ Beat" at the bottom of a column.
 *
 * Both views share the inspector (title, text, lane, time, colour, scene link incl. "create the
 * scene in the script", image, discussion), structure templates and undo. Pointer Events throughout,
 * so mouse, pen and touch work the same.
 */
import { shortcutLetter } from './keys';
import { announce, LiveLine } from './announce';
import { swapKeeping } from './keepel';
import { boardMark, isMine, passesStatus, personKey, setBoardMark, statusName, type MarkPatch } from './work';
import { actKey, cardKey, seqKey, type WorkPerson } from './workdata';
import { assignItems, markChips, markWords, personLabel, statusItems, type WorkUi } from './workmenus';
import { ACT_COLORS, Beat, BeatBoardData, BeatBoardMode, BibleEntity, Block, CARD_TYPE_LABELS, CARD_TYPES, CardType, emptyBoard, LANE_COLORS, laneOf, lineMap, type MergeConflict, PageSize, SCENE_LIST_MAX, sceneKey, SEQ_MAX, SEQ_MIN_LENGTH, SEQ_NAME_MAX, SeqEntry, StoryAct, StoryLane, STORY_ROLES, STORY_VALUES, type StoryValue } from './types';
import { plural, pluralForm } from './workspacestatus';
import { CanvasView, cardsAcc, cardsDone, typeIcon, type CanvasLockInfo } from './canvasview';
import { autoLayout, followLanes, SHEET_SNAPS, sheetAfterDrag, sheetAfterKey, sheetOnOpen, type Band, type SheetSnap } from './canvas';
import { aroundField, giveBack, noteFocus, typingTarget } from './focusreturn';
import type { LostEdit } from './goneedit';
import { fieldPlace, followProject, keepWith, keptPart, redrawAround, syncActive } from './livefield';
import { holdScroll } from './redraw';
import { afterClick, focusView, LeftBehind, onceLeft } from './leftbehind';
import { getSetting, onSetting, setSetting } from './settings';
import type { SceneInfo } from './scenes';
import { renderThread } from './thread';
import { MenuItem, menuButton, showContextMenu } from './contextmenu';
import { LONG_PRESS_MS, MENU_ECHO_MS } from './gesture';
import { relatedMenu, revealItems, revealMenu, showFound } from './navigate';
import { buttonName } from './btnname';
import { enableMultiSort } from './multisort';
import { pickImages } from './images';
import { ask, notify } from './fileio';
import { askDelete, goesOn, holdsHere, NOW_READONLY, OTHER_PROJECT } from './askdelete';
import { sameProjectStill } from './projectturn';
import { stableStringify } from './cloud/engine';
import { attachPinch } from './contentzoom';
import { BoardHistory, boardEntries, canvasKey } from './boardhistory';
import { cardEntities, extraLines, hasLine, nextValue, tagHighlightChoices, roleLabel, setEntity, setExtraLine, setRole, setValue, tagsOf, tagsText, valueLabel, valueName, valueSign } from './beattags';
import { addSequence, freeGap, groupBySequence, removeSequence, renameSequence, seqName, seqOfBeat, seqRanges, setSeqSpan, type SeqRange } from './sequences';
import { cardsAt, clampTime, keyTime, playheadText, spanAt, timeOfScene } from './playhead';
import { characterLayer, characters, densityLayer, paceLayer, signed, summary, valueArc, valueCells, valueSummary, type HeatCell, type LayerKind } from './heatmap';
import { actPaces, beatPace, offCardsOfAct, pagesOf, paceIndex, paceOff, paceText, runsOver, scriptTimes, signedMin, type BeatPace, type PaceIndex, type ScriptTimes } from './pacing';
import { addMoreScene, bibleCharacterOf, cardsForScenes, charactersOfBeat, coverage, dimReason, highlightSet, type Highlight, type HighlightSet, moreScenes, removeMoreScene, sceneLabelOf, scenesOfBeat, setMainScene } from './beatscenes';
import { addLink, chainOf, hasLinks, LINK_LABEL_MAX, linksOfBeat, looseEnds, removeLink, reverseLink, setLinkLabel, shownLinks, timeConflict, type LinkKind, type ShownLink } from './links';
import { clipGraphemes, clipText, graphemeCount, iso, stripInvisible, UNITS_PER_CHAR } from './shorttext';
import { beatParagraph, buildTreatment } from './treatment';
import { citedEl, citeField, TEXT_CITE_KEY, type CiteField, type CiteFieldHost } from './textrefsview';
import { plainCiteText } from './textrefs';
import { chronoJumps, chronoLabel, chronoOrder, clearChrono, dropInChrono, hasChrono, JUMP_TEXT, moveInChrono, setChronoLabel, stepInChrono, CHRONO_LABEL_MAX, type ChronoJump } from './chrono';
import {
  actIndexAt,
  actRanges,
  addAct,
  addLane,
  applyTemplate,
  beatsByAct,
  cardTypeOf,
  deleteBeats,
  dropIntoAct,
  fmtMin,
  newBeat,
  removeAct,
  removeLane,
  resizeAct,
  sceneLineMismatch,
  scriptTimeline,
  setCardTypes,
  sortBeats,
  type SceneSpan,
  STRUCTURE_TEMPLATES,
  totalLength,
} from './story';

export interface BeatBoardEvents {
  change(): void;
  openScene(sceneId: string): void;
  exportTeam(): void;
  /** Opens the outline export (PDF / text, #252). */
  exportOutline?(): void;
  /** Opens the treatment and bible export (PDF / text, #268). */
  exportTreatment?(): void;
  toggleSplit(): void;
  /** Inserts a scene for the beat into the script; returns the new scene's id. */
  createScene(beat: Beat): string | null;
  /**
   * Gives a scene a line (its key, D-132) – a step of the script's history; returns how to undo it (null =
   * not done). The Beat Board says it with „Zpět“ (its ↶ is its own history).
   */
  sceneLine?(sceneId: string, key: string): (() => void) | null;
  /** The Project Bible's entries (characters and places tag cards, #256); none = no Bible. */
  entities?(): readonly BibleEntity[];
  /** Citations of research sources in a card's text (#286, D-194); none = the text as it is. */
  cites?(): CiteFieldHost | undefined;
  /** The project's conflicts: a text kept from a deleted item (#620). */
  conflicts?(): MergeConflict[] | undefined;
  /** Assignments and statuses (#348, D-174): the project's statuses, me, the people; none = not offered. */
  workUi?(): WorkUi | undefined;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
}

/**
 * A TV season or an episode (#361, D-180; seasonview.ts): the columns are episodes, linked cards open on the
 * other side (Alt+Enter, the inspector's button).
 */
export interface SeasonHooks {
  /** The word for a column (a season's acts are episodes); null = acts. */
  word(): string | null;
  /** A column's state (its episode's script), or null. */
  colNote(actId: string): string | null;
  /** A linked card's tooltip, or null when the card is not linked. */
  linkOf(beatId: string): string | null;
  /** The inspector's part for a linked card, or null. */
  inspector(beatId: string): HTMLElement | null;
  /** Opens a linked card on the other side. */
  openLink(beatId: string): void;
}

export interface BeatBoardContext {
  scenes: SceneInfo[];
  blocks: Block[];
  pageSize: PageSize;
}

const HEAD_W = 150;
/** Height of a beat block on the timeline (px). */
const BEAT_H = 42;
/** Width of one place in the story's chronology (#167): the cards are laid one per place. */
const SLOT = 136;
/** Arrows as text, never as colour emoji (U+FE0E). */
const TEXT_ARROWS = '\u2190\uFE0E \u2192\uFE0E';
const TEXT_ARROWS_V = '\u2191\uFE0E \u2193\uFE0E';
const MIN_ZOOM = 2;
const MAX_ZOOM = 80;
const SNAP = 0.5;
/** How much of a card's text its name for screen readers says (#195). */
const CARD_TEXT_SAID = 120;
const UNDO_LIMIT = 100;
const BEAT_COLORS = ['#f5c451', '#f0a35e', '#e5484d', '#e66fb3', '#b18cf0', '#3e8ef7', '#2ec4b6', '#46a758', '#9a9ca8', '#2b2d33'];

type Selection = { kind: 'beat' | 'act' | 'lane' | 'seq'; id: string } | null;

/** `sl` = horizontal scroll at the start of the drag (the timeline auto-scrolls near its edges). */
type Drag =
  | { kind: 'move'; id: string; sx: number; sy: number; sl: number; start: number; lane: string; moved: boolean; bands?: Band[] }
  | { kind: 'resize-r' | 'resize-l'; id: string; sx: number; sl: number; start: number; length: number; moved: boolean }
  | { kind: 'act'; index: number; sx: number; sl: number; length: number; moved: boolean }
  | { kind: 'chrono'; id: string; sx: number; sl: number; from: number; moved: boolean; wrote?: boolean };

function inkFor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '#16161a';
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#16161a' : '#ffffff';
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * At most `max` characters as the user sees them (D-120: an emoji is one, not two or eleven UTF-16 units
 * as with maxLength); `maxLength` only stops an endless paste.
 */
function limitChars(f: HTMLInputElement, max: number) {
  f.maxLength = max * UNITS_PER_CHAR;
  // Registered first: the field's own listeners see the clipped value.
  // Invisible characters are not counted (they are not stored): over the limit, they go from the field too.
  // Over the limit, what was just typed or pasted is cut at the caret (as maxLength) – never the end.
  const clip = () => {
    if (graphemeCount(stripInvisible(f.value)) <= max) return;
    const at = f.selectionEnd ?? f.value.length;
    const after = clipGraphemes(stripInvisible(f.value.slice(at)), max);
    const before = clipGraphemes(stripInvisible(f.value.slice(0, at)), Math.max(0, max - graphemeCount(after)));
    f.value = before + after;
    f.setSelectionRange(before.length, before.length);
  };
  // Never in the middle of an IME composition (it would break it): clipped when it ends.
  f.addEventListener('input', (e) => !(e as InputEvent).isComposing && clip());
  f.addEventListener('compositionend', clip);
}

function btn(cls: string, text: string, label?: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  // The name = the visible text; the explanation is the tooltip / description (#130).
  const name = buttonName(text, label);
  if (name) b.setAttribute('aria-label', name);
  if (label) b.title = label;
  return b;
}

const snap = (t: number, step = SNAP) => Math.round(t / step) * step;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** What the screen reader hears when the board turns the status filter off itself (#525). */
const STATUS_FILTER_OFF = 'Filtr stavu vypnut – zobrazeny kartičky všech stavů.';

export class BeatBoard {
  private data: BeatBoardData = emptyBoard();
  private ctx: BeatBoardContext = { scenes: [], blocks: [], pageSize: 'a4' };
  private timesCache: ScriptTimes | null = null;
  /** Playhead of the timeline (#162): a place in story time, never saved; per project until it closes. */
  private playhead = 0;
  /** The character of the „Postava“ layer (in this window only). */
  private layerChar = '';
  /** The script row of the last timeline render (the playhead reads the scene under it). */
  private spansCache: SceneSpan[] = [];
  /** The editor scene the playhead last followed (a return from the editor moves it only for another one). */
  private followed = '';
  /** The layer windows of the last timeline render (the readout says the value under the playhead). */
  private heatCache: { what: string; cells: HeatCell[] } | null = null;
  /** Announces playhead moves that do not come from the focused slider itself. */
  private phLive!: LiveLine;
  /** Per render (cards change between renders). */
  private paceCache: PaceIndex | null = null;
  private toolbar: HTMLElement;
  private timelineHost: HTMLElement;
  private actsHost: HTMLElement;
  /** The treatment (#268): the board as prose, read only. */
  private treatHost: HTMLElement;
  private inspector: HTMLElement;
  /** The chosen item deleted by a collaborator under the caret (#620). */
  private left: LeftBehind;
  /** What the inspector shows as drawn last (`sel` is let go as soon as its item is gone). */
  private shownSel: Selection | null = null;
  /** The inspector's content (rebuilt on every change); the sheet's handle stays outside it. */
  private insBody!: HTMLElement;
  private grip!: HTMLElement;
  /** Height of the bottom sheet in a narrow window (D-068). */
  private sheet: SheetSnap = 'low';
  private narrow = typeof matchMedia === 'function' ? matchMedia('(max-width: 900px)') : null;
  private canvas: CanvasView;
  private sel: Selection = null;
  /** Selected beats (several only on the canvas); `sel` is the main one, shown in the other views. */
  private multi = new Set<string>();
  /** A delete confirmation is open. */
  private asking = false;
  private laneFilter = '';
  /** The status filter (#348, D-174): '' = all, '-' = without a status, else a status id. Only in this session. */
  private statusFilter = '';
  /** The status filter's select in the toolbar (kept in step with `statusFilter` on every redraw, #525). */
  private statusFilterEl: HTMLSelectElement | null = null;
  /** The cards of the last redraw: a new one the status filter would hide turns the filter off (#525). */
  private knownBeats: Set<string> | null = null;
  /** The filter's select in the bar and what its options show (rebuilt when lanes change, #195). */
  private laneFilterEl: HTMLSelectElement | null = null;
  /**
   * Tools of the toolbar that may go into „Další ▾“ when the bar is too narrow (#291), in the order they go
   * (the least used first); `items` = the same actions in the menu.
   */
  private overflow: { el: HTMLElement; items: () => MenuItem[] }[] = [];
  private moreBtn: HTMLButtonElement | null = null;
  private fitObserver: ResizeObserver | null = null;
  private laneFilterSig = '';
  /**
   * One highlight at a time (#165 / #166): a character or the chain of a card; the other cards are
   * dimmed in all three views. Only in this session (like the lane filter), never saved.
   */
  private hl: Highlight | null = null;
  /** Cards and links of the highlight (undefined = not computed since the last render). */
  private hlCache: HighlightSet | null | undefined;
  /** The character select and the chip of the highlight in the toolbar (kept across toolbar renders). */
  private hlBox = (() => {
    const box = h('div', 'group bb-hl-group');
    // The bar lies outside the Beat Board's host (a slot of the context bar): Esc here ends the
    // highlight too (an open list of the select closes itself first).
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.hl) return;
      e.preventDefault();
      e.stopPropagation();
      this.setHighlight(null);
    });
    return box;
  })();
  private drag: Drag | null = null;
  /** A sequence is being dragged on the timeline (#253): the board is busy. */
  private seqDragging = false;
  /** Lane heights during a drag (lanes only grow while dragging). */
  private dragLaneH = new Map<string, number>();
  /** The last press for a double click / tap the browser can't see (the view redraws between, #195). */
  private lastPress: { what: string; t: number; x: number; y: number } | null = null;
  /** A card's focus is being given back after a redraw (focusin must not select it). */
  private refocusing = false;
  /** When Tab was last pressed in the page: only a card reached by Tab is selected by its focus (G4). */
  private tabAt = -Infinity;
  /** When a key was last pressed on the board: a refocused card is scrolled into view only then (G4). */
  private keyAt = -Infinity;
  /** A long press waiting to open a menu (#195): its pointer and how to stop it. */
  private press: { id: number; stop: () => void } | null = null;
  /** When a long press last opened a menu: the system's contextmenu of the same press is not a second one. */
  private menuAt = -Infinity;
  /** The card of the timeline / acts the keyboard was last on: the view's tab stop when none is selected (#195). */
  private roving = '';
  private history = new BoardHistory(UNDO_LIMIT);
  private notice: HTMLElement;
  /** „Volné konce (N)“ in the toolbar (D-111); kept across toolbar renders, updated by renderLoose. */
  private looseBtn: HTMLButtonElement = (() => {
    const le = menuButton(btn('btn bb-loose', 'Volné konce (0)', 'Přípravy, které zatím nemají vyplacení'));
    le.hidden = true;
    le.addEventListener('click', () => {
      const r = le.getBoundingClientRect();
      const items: MenuItem[] = looseEnds(this.data).map((l) => ({
        label: this.beat(l.from)?.title || 'Bez názvu',
        action: () => this.jumpToBeat(l.from),
      }));
      if (items.length) showContextMenu(r.left, r.bottom + 4, items, { opener: le, label: 'Volné konce' });
    });
    return le;
  })();
  private noticeTimer = 0;
  private visible = false;
  private readOnly = false;
  /** Positions and types of the canvas may not be changed now (D-090 (4)); null = they may. */
  private canvasLock: CanvasLockInfo | null = null;
  private pendingExternal = false;
  private scroll: HTMLElement | null = null;
  private actsDnd: { isDragging(): boolean; cancel(): void };
  /** „Řadit: podle scénáře | podle děje“ (#167) of the timeline and the acts – a view of this window, never saved. */
  private order: 'script' | 'story' = 'script';
  /** A season / an episode (#361, D-180): set by the app; null = an ordinary project. */
  season: SeasonHooks | null = null;
  private addActBtn: HTMLButtonElement | null = null;

  constructor(
    private host: HTMLElement,
    private ev: BeatBoardEvents,
    /** Where the view's own bar goes (a slot of the app's context bar – D-088); none = above the view. */
    private bar?: HTMLElement,
  ) {
    host.classList.add('bb');
    this.toolbar = h('div', 'bb-toolbar');
    const body = h('div', 'bb-body');
    const main = h('div', 'bb-main');
    this.timelineHost = h('div', 'tl');
    this.actsHost = h('div', 'ab');
    this.treatHost = h('div', 'bb-treat');
    this.treatHost.addEventListener('click', (e) => this.onTreatPick(e));
    this.treatHost.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.key === 'Enter' || e.key === ' ') && this.onTreatPick(e)) e.preventDefault();
      // ↑ ↓ Home End between the paragraphs (one tab stop for the prose, #195).
      else if (/^(ArrowUp|ArrowDown|Home|End)$/.test(e.key) && this.treatStep(e)) e.preventDefault();
    });
    this.canvas = new CanvasView({
      data: () => this.data,
      scenes: () => this.ctx.scenes,
      readOnly: () => this.readOnly,
      canvasLock: () => (this.readOnly ? null : this.canvasLock),
      lockedAttempt: () => this.lockedAttempt(),
      selection: () => this.selectedBeats(),
      select: (ids, mode) => this.selectBeats(ids, mode),
      mutate: (fn, opts) => {
        if (this.readOnly) return;
        // Every write of the canvas goes through here: none while it is locked (also a gesture running then).
        if (this.canvasLock) {
          this.lockedAttempt();
          // A drag ended while locked: the cards go back to where they are in the data.
          this.renderMain();
          return;
        }
        this.record(opts?.tag ?? '');
        fn(this.data);
        this.changed();
      },
      deleteBeats: (ids) => void this.deleteBeatsAsk(ids),
      setTypes: (ids, t) => this.setTypes(ids, t),
      laneMenu: (ids) => this.laneMenu(ids),
      laneForNew: () => this.laneForNew(),
      laneVisible: (laneId) => this.laneShown(laneId),
      cardVisible: (b) => this.laneVisible(b),
      highlight: () => this.highlight(),
      dimNote: (id) => {
        const x = this.beat(id);
        return x ? this.dimNote(x) : '';
      },
      showAllLanes: () => this.setLaneFilter(''),
      showAllStatuses: () => this.showAllStatuses(),
      statusFiltered: () => !!this.statusFilter,
      actChips: (actId) => this.markChipsOf(actKey(actId)),
      selectLane: (laneId) => this.select({ kind: 'lane', id: laneId }),
      focusInspector: () => this.focusInspector(),
      showTemplates: (anchor, fallback) => this.showTemplateMenu(anchor, fallback),
      gestureEnded: () => {
        if (this.pendingExternal) this.refreshExternal();
      },
      tagMarks: (id) => {
        const x = this.beat(id);
        return x ? this.tagMarks(x) : null;
      },
      tagsText: (id) => {
        const x = this.beat(id);
        return x ? [tagsText(this.data, x, this.entities()), this.workText(x)].filter(Boolean).join(', ') : '';
      },
      tagSig: (id) => {
        const x = this.beat(id);
        return x ? this.tagSig(x) : '';
      },
      cardText: (text) => this.citedText('p', 'cv-card-text', text),
      readText: (text) => this.readText(text),
      cycleValue: (ids, dir) => this.cycleValue(ids, dir),
      tagMenus: (ids) => this.tagMenus(ids),
      focusLink: (linkId) => {
        const l = shownLinks(this.data).find((x) => x.id === linkId);
        if (!l) return;
        this.select({ kind: 'beat', id: l.from });
        if (this.sheet === 'low') this.setSheet('mid');
        setTimeout(() => this.inspector.querySelector<HTMLInputElement>(`li[data-link="${CSS.escape(linkId)}"] .bb-link-label`)?.focus(), 0);
      },
    });
    main.append(this.timelineHost, this.actsHost, this.treatHost, this.canvas.el);
    this.attachTimelinePinch();
    // The scale changed in another window of this device: the timeline follows (D-089).
    onSetting('timelineZoom', () => {
      if (!this.ownZoom && this.mode === 'timeline') this.renderMain();
    });
    // The layer changed in another window of this device (#162).
    onSetting('timelineLayer', () => {
      if (this.mode === 'timeline' && !this.drag) this.renderMain();
    });
    this.inspector = h('aside', 'bb-inspector');
    this.inspector.setAttribute('aria-label', 'Vlastnosti');
    this.buildSheet();
    this.left = new LeftBehind({
      root: this.inspector,
      items: () => (this.insBody.childElementCount ? [this.inspector] : []),
      key: () => `${this.shownSel?.kind ?? ''}:${this.shownSel?.id ?? ''}`,
      there: (kind, id) => !!id && !!this.selected({ kind, id } as Selection),
      project: () => ({ mergeConflicts: this.ev.conflicts?.() }),
      draw: () => this.renderInspector(),
      drawsAround: true,
      home: () => this.host.focus({ preventScroll: true }),
    });
    body.append(main, this.inspector);
    this.notice = h('div', 'bb-notice');
    this.notice.setAttribute('role', 'group');
    this.notice.setAttribute('aria-label', 'Hlášení');
    this.notice.hidden = true;
    this.phLive = new LiveLine('bb-sr');
    if (bar) {
      bar.replaceChildren(this.toolbar);
      host.replaceChildren(body, this.notice, this.phLive.el);
    } else host.replaceChildren(this.toolbar, body, this.notice, this.phLive.el);
    host.tabIndex = -1;

    // A long press (finger, pen) opens the menu of a card / lane head (#195) – before the press redraws it.
    host.addEventListener('pointerdown', (e) => this.startPressMenu(e), true);
    this.timelineHost.addEventListener('pointerdown', (e) => this.onTimelineDown(e));
    // A lane's name by the keyboard (Enter / Space): the pointer selects it on pointerdown (#195).
    this.timelineHost.addEventListener('click', (e) => {
      const head = (e.target as HTMLElement).closest<HTMLElement>('[data-lane-head]');
      if (head && e.detail === 0) {
        this.select({ kind: 'lane', id: head.dataset.laneHead! });
        this.focusInspector();
      }
      // A card activated by a screen reader (a click without a pointer, G4): as Enter – its inspector.
      const card = (e.target as HTMLElement).closest<HTMLElement>('.tl-beat');
      if (card && e.detail === 0 && card.dataset.beat) {
        if (!(this.sel?.kind === 'beat' && this.sel.id === card.dataset.beat)) this.select({ kind: 'beat', id: card.dataset.beat });
        this.focusInspector();
      }
    });
    // On the board itself: the menu key goes to the focused board (cards aren't focusable), D-128.
    host.addEventListener('contextmenu', (e) => this.onViewMenu(e));
    host.addEventListener('keydown', (e) => {
      this.keyAt = performance.now();
      this.onKey(e);
    });
    // Tab anywhere in the page (from the toolbar, the inspector …): the next focusin came by the keyboard.
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') this.tabAt = performance.now();
    }, true);
    // A card reached by Tab (#195): selected – the keys below (arrows, Delete, Enter) then act on it. Only by
    // Tab (G4): never when the window gets its focus back (Alt+Tab) or a click / tap focuses it (the click
    // selects on its own – a redraw here would lose a double tap).
    host.addEventListener('focusin', (e) => {
      const card = (e.target as HTMLElement).closest?.<HTMLElement>('.tl-beat, .ab-card');
      const id = card?.dataset.beat ?? card?.dataset.id;
      if (!card || card !== e.target || !id) return;
      this.roving = id;
      // The focused card is the view's only tab stop (also after a redraw gave the focus to a neighbour, G4).
      if (card.tabIndex !== 0) {
        this.cardView()?.querySelectorAll<HTMLElement>('.tl-beat, .ab-card').forEach((c) => (c.tabIndex = -1));
        card.tabIndex = 0;
      }
      if (this.busy() || this.refocusing) return;
      if (performance.now() - this.tabAt > 500) return;
      if (this.sel?.kind === 'beat' && this.selectedBeats().has(id)) return;
      this.select({ kind: 'beat', id });
    });

    this.actsDnd = enableMultiSort(this.actsHost, {
      item: '.ab-card',
      list: '.ab-list',
      zone: '.ab-col',
      ignore: 'button, input, textarea',
      scrollers: () => [...this.actsHost.querySelectorAll<HTMLElement>('.ab-cols, .ab-list')],
      accepts: () => !this.readOnly,
      // A finger held on a card picks it up (the drag): lifted without moving, its menu (#195).
      onHold: (item, x, y) => {
        const id = item.dataset.id;
        if (!id || !this.beat(id)) return;
        this.menuAt = performance.now();
        this.cardContextMenu(id, x, y, this.host);
      },
      onDrop: (item, _from, to, index) => {
        if (to.dataset.chrono) return this.dropChrono(item.dataset.id!, index);
        const ai = Number(to.dataset.act);
        const group = beatsByAct(this.data, (b) => this.laneVisible(b))[ai];
        this.record();
        dropIntoAct(this.data, item.dataset.id!, ai, index, group?.beats ?? []);
        this.changed();
      },
    });
  }

  // ------------------------------------------------------------------ public API

  /** `same` = the project shown again (a newer version of it): its card stays chosen, a comment being written goes on (#761). */
  load(data: BeatBoardData, same = false) {
    const sel = same ? this.sel : null;
    const at = same ? typingTarget() : null;
    const comment = at instanceof HTMLTextAreaElement && at.matches('.thread-input') && this.insBody.contains(at) ? [at.selectionStart, at.selectionEnd] : null;
    // Another project: the canvas of the previous one is left (D-067: „Vybrat“ off without a question).
    this.canvas.hide('project');
    this.data = data;
    this.sel = this.selected(sel) ? sel : null;
    this.multi.clear();
    // The lane ids repeat across projects (lane1 …): the filter of the previous one never carries over.
    this.laneFilter = '';
    // The screen reader's last word about the previous project's status filter goes with it (#525).
    if (this.statusFilter) this.phLive.textContent = '';
    this.statusFilter = '';
    this.knownBeats = null;
    this.playhead = 0;
    this.followed = '';
    this.layerChar = '';
    this.hl = null;
    this.hlCache = undefined;
    this.history.reset(boardEntries(data));
    this.render();
    if (this.visible && this.mode === 'canvas') this.canvas.show(null);
    else this.canvas.hide();
    const field = comment && this.insBody.querySelector<HTMLTextAreaElement>('.thread-input');
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(comment[0], comment[1]);
  }

  setContext(ctx: BeatBoardContext) {
    this.ctx = ctx;
    this.timesCache = null;
    this.hlCache = undefined;
    if (this.visible && !this.busy()) {
      this.renderMain();
      // The pace in the inspector follows the script too (the script beside the Beat Board), but never
      // while the user types in it.
      this.refreshInspector();
    }
  }

  setVisible(v: boolean) {
    this.visible = v;
    if (v) this.render();
    if (v && this.mode === 'canvas') this.canvas.show(this.sel?.kind === 'beat' ? this.sel.id : null);
    else this.canvas.hide();
  }

  /** Viewers of a shared project: look around, but no changes. */
  setReadOnly(ro: boolean) {
    // (Told again at every step of joining a shared project: nothing to draw – a comment is being written, #781.)
    if (ro === this.readOnly) return;
    this.readOnly = ro;
    this.host.classList.toggle('read-only', ro);
    this.renderAround();
  }

  /**
   * The canvas is locked until the shared state is shown (D-090 (4)): positions and types stay as they
   * are; the timeline, texts and deleting stay. Kept over `load()` (the controller decides per load).
   */
  setCanvasLock(lock: CanvasLockInfo | null) {
    if (lock?.text === this.canvasLock?.text && !!lock === !!this.canvasLock) return;
    this.canvasLock = lock;
    this.host.classList.toggle('canvas-locked', !!lock);
    this.renderAround();
  }

  /** All of the view drawn again; what is being written (a comment) is written on, at the same place. */
  private renderAround() {
    if (!this.visible) return;
    const at = this.host.contains(document.activeElement) ? noteFocus(true) : null;
    this.render();
    giveBack(at);
  }

  /** Why and what to do is in the bar of the canvas: only there above, elsewhere the way to it (#598). */
  private lockedText(what = 'Plátno') {
    return `${what} je zatím zamčené – ${this.mode === 'canvas' ? 'podrobnosti v pruhu nahoře' : 'proč a co s tím, najdete v zobrazení Plátno'}.`;
  }

  private lockedAt = 0;
  private lockedAttempt() {
    // Once per 4 s – a held arrow key or a drag must not repeat it over and over.
    const now = Date.now();
    if (now - this.lockedAt < 4000) return;
    this.lockedAt = now;
    this.showNotice(this.lockedText());
  }

  /** Entries of the canvas (positions, types, links): frozen while it is locked. */
  private frozen(): ((key: string) => boolean) | undefined {
    return this.canvasLock ? canvasKey : undefined;
  }

  /** The data was replaced by collaborators' changes. */
  refreshExternal() {
    // Collaborators' changes are never part of a local undo step; a running gesture keeps its step.
    this.history.external(boardEntries(this.data), this.busy());
    if (this.busy()) {
      this.pendingExternal = true;
      return;
    }
    this.pendingExternal = false;
    if (this.sel && !this.selected()) this.sel = null;
    // Brought back while its field is still being written in (#620): chosen again.
    if (!this.sel && this.selected(this.shownSel) && this.inspector.contains(typingTarget())) this.sel = this.shownSel;
    for (const id of this.multi) if (!this.beat(id)) this.multi.delete(id);
    if (!this.visible) return;
    this.renderMain();
    // Never under a button of it being pressed.
    afterClick(() => this.visible && this.refreshInspector());
  }

  setSplit(on: boolean) {
    this.toolbar.querySelector('.bb-split')?.setAttribute('aria-pressed', String(on));
  }

  /**
   * Call right BEFORE collaborators' data replaces the local data: a local change in progress (a
   * drag on the timeline changes the data while moving) goes into its undo step first, so the
   * collaborators' changes can never become part of it.
   */
  /** Statuses or marks of the project changed outside the board (#348, D-174): cards, filters and the inspector follow. */
  workChanged() {
    this.hlCache = undefined;
    if (!this.visible || this.busy()) return;
    this.renderToolbar();
    this.renderMain();
    this.refreshInspector();
  }

  beforeExternal() {
    this.history.commit(boardEntries(this.data));
  }

  undo() {
    if (this.readOnly || this.busy()) return;
    this.applyHistory(this.history.undo(this.data, this.frozen()));
  }

  redo() {
    if (this.readOnly || this.busy()) return;
    this.applyHistory(this.history.redo(this.data, this.frozen()));
  }

  private applyHistory(r: { applied: number; skipped: number; refused?: boolean } | null) {
    if (!r) return;
    if (r.refused) return this.lockedAttempt();
    if (this.sel && !this.selected()) this.sel = null;
    for (const id of this.multi) if (!this.beat(id)) this.multi.delete(id);
    if (r.applied) this.ev.change();
    this.render();
    if (r.skipped) this.showNotice(r.applied ? 'Část změn mezitím upravil kolega – ta zůstala beze změny.' : 'Tuto změnu mezitím upravil kolega – zůstala beze změny.');
  }

  /** Short message at the bottom of the Beat Board (no dialog). */
  /** Taken before a question or a choice of a file: whether its answer still holds (#775). */
  private holds = () => holdsHere((t) => this.showNotice(t), () => this.readOnly);

  private showNotice(text: string, undo?: () => void) {
    clearTimeout(this.noticeTimer);
    this.notice.textContent = text;
    announce(text); // the bar itself is no live region: one shown with its text is not read (#598)
    if (undo) {
      // A step of another history (the script's): undone from here, the ↶ of the Beat Board doesn't reach it.
      const b = btn('btn small-btn bb-notice-undo', 'Zpět');
      b.addEventListener('click', () => {
        this.notice.hidden = true;
        undo();
      });
      this.notice.append(' ', b);
    }
    this.notice.hidden = false;
    // Never taken away from under the focus – but gone soon after it leaves (G4: never shown for good).
    const hide = () => {
      if (this.notice.contains(document.activeElement)) this.noticeTimer = window.setTimeout(hide, 2000);
      else this.notice.hidden = true;
    };
    this.noticeTimer = window.setTimeout(hide, undo ? 8000 : 4000);
  }

  // ------------------------------------------------------------------ data helpers

  /** Call before every change (undo point). `tag`: repeated calls with it within 500 ms = one step. */
  private record(tag = '') {
    this.history.record(tag);
  }

  /** The timeline / acts show the story's chronology (#167); the canvas never does. */
  private get byStory(): boolean {
    return this.order === 'story' && (this.mode === 'timeline' || this.mode === 'acts');
  }

  private setOrder(o: 'script' | 'story') {
    if (o === this.order) return;
    this.order = o;
    this.render();
  }

  /**
   * Every change of the chronology goes through here (#167). Never while the canvas is locked: the
   * first move writes keys for all cards – into a section other people's entries may be missing from
   * (D-090). Returns true when something changed.
   */
  private chronoEdit(fn: () => string[], tag = ''): boolean {
    if (this.readOnly) return false;
    if (this.canvasLock) {
      this.lockedAttempt();
      return false;
    }
    this.record(tag);
    if (!fn().length) return false;
    this.changed();
    return true;
  }

  /** A card dropped at `index` of the acts' chronological list (the shown cards, without it). */
  private dropChrono(id: string, index: number) {
    // The card goes to its place in the story's world, its time stays; cards hidden by the lane filter
    // are passed over (the list shows the others).
    const shown = chronoOrder(this.data)
      .filter((b) => this.laneVisible(b))
      .map((b) => b.id);
    if (!this.chronoEdit(() => dropInChrono(this.data, id, shown, index))) this.renderMain();
  }

  /** „V ději: 3. z 12“ of a card (screen readers hear it after a move). */
  private chronoPlace(id: string): string {
    const order = chronoOrder(this.data);
    const i = order.findIndex((x) => x.id === id);
    return i < 0 ? '' : `V ději: ${i + 1}. z ${order.length}`;
  }

  /** The jump mark of a card told out of its place in the story's world: a shape with words, never just colour. */
  private jumpMark(j: ChronoJump, cls: string): HTMLElement {
    const m = h('span', `${cls} ${j}`, JUMP_TEXT[j].mark);
    m.setAttribute('role', 'img');
    m.setAttribute('aria-label', JUMP_TEXT[j].text);
    m.title = `Ve scénáři: ${JUMP_TEXT[j].text}`;
    return m;
  }

  /** Every local change of the data goes out through here (undo step + save / sync). */
  private emit() {
    this.history.commit(boardEntries(this.data));
    this.ev.change();
  }

  /** The inspector is rendered first: it changes the width the timeline fits into. */
  private changed(inspector = true) {
    this.emit();
    // From a number's or a link's `change`: the focus is still on its way to the next field (#636).
    const later = () => {
      this.refreshInspector();
      this.renderMain();
    };
    if (onceLeft(this.inspector, later)) return;
    if (inspector) aroundField(() => this.renderInspector());
    this.renderMain();
  }

  private beat(id: string) {
    return this.data.beats.find((b) => b.id === id);
  }

  /** „scénář 31 min“ of an act (#161); running over the plan = „▲“ with the words, never just colour. */
  private actPaceEl(real: number, over: boolean, cls: string): HTMLElement {
    const e = h('span', cls + (over ? ' over' : ''));
    // The „▲“ never gets cut off in a narrow act: the words may (they are in the tooltip and inspector).
    if (over) e.append(h('span', 'bb-over', '▲'));
    e.append(h('span', 'bb-real-text', `scénář ${fmtMin(real)} min`));
    if (over) e.append(h('span', 'bb-sr', ' – delší než plán'));
    return e;
  }

  private actPaceText(real: number, plan: number, over: boolean): string {
    return `plán ${fmtMin(plan)} min · scénář ${fmtMin(real)} min (${signedMin(real - plan)})${over ? ' – scénář je delší než plán' : ''}`;
  }

  private paceIdx(): PaceIndex {
    return (this.paceCache ??= paceIndex(this.data, this.times()));
  }

  /** Real places of the scenes in the script (#160): computed once per script context. */
  private times(): ScriptTimes {
    return (this.timesCache ??= scriptTimes(this.ctx.blocks, this.ctx.scenes, this.ctx.pageSize));
  }

  /** The pace mark of a card whose pace is off the plan (#160): a shape with text, never just colour. */
  private paceMark(b: Beat): HTMLElement | null {
    const p = beatPace(this.data, b, this.times(), this.paceIdx());
    if (!paceOff(p)) return null;
    const m = h('span', 'bb-pace', '±');
    const t = paceText(p!);
    m.title = t;
    m.setAttribute('role', 'img');
    m.setAttribute('aria-label', t);
    return m;
  }
  private lane(id: string) {
    return this.data.lanes.find((l) => l.id === id);
  }
  private selected(s = this.sel): Beat | StoryAct | StoryLane | SeqEntry | undefined {
    if (!s) return undefined;
    if (s.kind === 'seq') return this.seqRange(s.id)?.entry;
    return s.kind === 'beat' ? this.beat(s.id) : s.kind === 'act' ? this.data.acts.find((a) => a.id === s.id) : this.lane(s.id);
  }

  /** A sequence of an act that exists (D-142); undefined = gone (a colleague, Zpět) or its act is gone. */
  private seqRange(id: string): SeqRange | undefined {
    return seqRanges(this.data).find((r) => r.id === id);
  }
  private colorOf(b: Beat) {
    return b.color || this.lane(b.laneId)?.color || LANE_COLORS[0];
  }
  private laneVisible(b: Beat) {
    return this.laneShown(b.laneId) && this.statusShown(b);
  }
  /**
   * A card just made here (+ Beat, a double click, the canvas …) is selected; when the status filter would hide
   * it, the filter goes off with a notice – a new card never vanishes unexplained (#525). A colleague's new
   * card is not selected and stays filtered.
   */
  private newCardFilter() {
    const known = this.knownBeats;
    this.knownBeats = new Set(this.data.beats.map((b) => b.id));
    if (!known || !this.statusFilter || this.sel?.kind !== 'beat' || known.has(this.sel.id)) return;
    const b = this.beat(this.sel.id);
    if (!b || this.statusShown(b)) return;
    this.statusFilterOff();
    this.phLive.textContent = ''; // the notice says it (#598)
    this.showNotice('Nová kartička nemá stav vybraný ve filtru – filtr stavu je vypnutý, zobrazeny jsou kartičky všech stavů.');
  }
  /**
   * The status filter turned off by the board itself (a card revealed or made, its status deleted): the screen
   * reader hears it as the select shows it – never the words of the filter that was (#525).
   */
  private statusFilterOff() {
    this.statusFilter = '';
    this.phLive.textContent = STATUS_FILTER_OFF;
  }
  /** „Zobrazit všechny stavy“ (the empty canvas under the status filter, #525). */
  private showAllStatuses() {
    this.statusFilter = '';
    this.render();
    this.phLive.textContent = 'Zobrazeny kartičky všech stavů.';
  }
  /** The status filter (#348, D-174): the card's own status. */
  private statusShown(b: Beat) {
    const ui = this.ev.workUi?.();
    return !this.statusFilter || !ui || passesStatus(ui.work(), boardMark(this.data, cardKey(b.id)), this.statusFilter);
  }
  private statusShownId(id: string) {
    const b = this.beat(id);
    return !b || this.statusShown(b);
  }
  /** The lane filter (#195): one lane shown in every view, or all of them. */
  private laneShown(laneId: string) {
    return !this.laneFilter || laneId === this.laneFilter;
  }
  /** Cards under a time the user can see (the lane filter hides the others). */
  private shownAt(t: number): Beat[] {
    return cardsAt(this.data, t).filter((b) => this.laneVisible(b));
  }

  /**
   * The one way cards change their lane (inspector, several cards, menus, ↑ ↓; #195): one undo step;
   * a lane hidden by the filter turns the filter off (the cards never vanish from view). Screen
   * readers hear where the cards went.
   */
  private setLane(ids: string[], laneId: string) {
    const lane = this.lane(laneId);
    if (this.readOnly || !lane) return;
    const moving = ids.map((id) => this.beat(id)).filter((b): b is Beat => !!b && b.laneId !== laneId);
    if (!moving.length) return;
    this.record();
    const before = this.canvasLock ? null : autoLayout(this.data).lanes;
    const from = new Map(moving.map((b) => [b.id, b.laneId]));
    for (const b of moving) b.laneId = laneId;
    // A card placed by hand on the canvas goes with its line into the new band (D-102 (a)); never while the
    // canvas is locked (D-090) – only the line changes then.
    if (before) followLanes(this.data, before, from);
    const unfiltered = !!this.laneFilter && this.laneFilter !== laneId;
    if (unfiltered) {
      this.laneFilter = '';
      this.renderToolbar();
    }
    this.changed();
    const n = moving.length;
    this.phLive.textContent =
      (n === 1 ? `Linka: ${lane.name || 'Linka'}` : `${n} ${n <= 4 ? 'kartičky' : 'kartiček'} v lince ${lane.name || 'Linka'}`) +
      (unfiltered ? ' – filtr linky zrušen, zobrazeny všechny linky.' : '');
  }

  /**
   * The card's line differs from its main scene's (D-132): said, never forced – and put right by one click
   * either way, each one undo step (the card: the Beat Board's; the scene: the script's, with „Zpět“ here).
   */
  private lineFixRow(b: Beat): HTMLElement | null {
    const line = sceneLineMismatch(this.data, b, this.ctx.scenes);
    const scene = line && this.ctx.scenes.find((s) => s.id === b.sceneId);
    if (!line || !scene) return null;
    const own = this.lane(b.laneId);
    const row = h('div', 'bb-row bb-linefix');
    row.setAttribute('role', 'note');
    row.append(h('p', 'small', `Scéna ${scene.label} je v lince „${line.name || 'Linka'}“, kartička v lince „${own?.name || 'Linka'}“.`));
    if (!this.readOnly) {
      const acts = h('div', 'bb-actions');
      const toCard = btn('btn small-btn', `Dát kartičku do linky „${line.name || 'Linka'}“`);
      toCard.addEventListener('click', () => this.setLane([b.id], line.id));
      acts.append(toCard);
      if (own && this.ev.sceneLine) {
        const toScene = btn('btn small-btn', `Dát scéně linku „${own.name || 'Linka'}“`);
        toScene.addEventListener('click', () => {
          const undo = this.ev.sceneLine?.(scene.id, sceneKey(own));
          if (!undo) return;
          this.renderInspector();
          this.showNotice(`Scéna ${scene.label} je teď v lince „${own.name || 'Linka'}“.`, undo);
        });
        acts.append(toScene);
      }
      row.append(acts);
    }
    return row;
  }

  /** „Linka ▸“ of a card menu: the lanes, ✓ at the one all the cards are in (#195). */
  private laneMenu(ids: string[]): MenuItem {
    const cards = ids.map((id) => this.beat(id)).filter((b): b is Beat => !!b);
    return {
      label: 'Linka',
      disabled: this.readOnly || !cards.length,
      submenu: this.data.lanes.map((l) => ({
        label: `${cards.every((b) => b.laneId === l.id) ? '✓ ' : ''}${l.name || 'Linka'}`,
        action: () => this.setLane(ids, l.id),
      })),
    };
  }
  private get mode(): BeatBoardMode {
    return this.data.view.mode;
  }
  /** `reveal` = scroll the timeline to the moved playhead (not while a press may start a drag). */
  private select(s: Selection, reveal = true) {
    // A selected card brings the playhead to its start (#162) – unless the playhead already lies in it
    // (picked under the playhead, or the user is comparing places inside a long card).
    const card = s?.kind === 'beat' ? this.beat(s.id) : undefined;
    const inside = card && cardsAt(this.data, this.playhead).some((x) => x.id === card.id);
    const moved = !!card && !inside && (this.sel?.kind !== 'beat' || this.sel.id !== card.id);
    if (moved) this.setPlayhead(card!.start, false);
    this.sel = s;
    this.multi = new Set(s?.kind === 'beat' ? [s.id] : []);
    this.renderInspector();
    this.renderMain();
    if (moved && reveal) this.revealPlayhead();
  }

  /** A drag / gesture is running in any view (re-renders wait). */
  private busy(): boolean {
    return !!this.drag || this.seqDragging || this.actsDnd.isDragging() || this.canvas.isBusy();
  }

  /**
   * Selected beats: several on the canvas, else the selected beat. `sel` is the truth: `multi` counts
   * only while it contains the selected beat (code that sets `sel` directly – "+ Beat", templates … –
   * thereby drops an old multi-selection). Beats hidden by the lane or the status filter are never selected (#525).
   */
  private selectedBeats(): Set<string> {
    if (this.sel?.kind !== 'beat') return new Set();
    const ids = this.multi.has(this.sel.id) ? [...this.multi] : [this.sel.id];
    return new Set(
      ids.filter((id) => {
        const b = this.beat(id);
        return (!this.laneFilter || b?.laneId === this.laneFilter) && (!b || this.statusShown(b));
      }),
    );
  }

  private selectBeats(ids: string[], mode: 'replace' | 'add' | 'toggle') {
    const next = mode === 'replace' ? new Set<string>() : new Set(this.selectedBeats());
    for (const id of ids) {
      if (!this.beat(id)) continue;
      if (mode === 'toggle' && next.has(id)) next.delete(id);
      else next.add(id);
    }
    this.multi = next;
    const main = [...next].pop();
    this.sel = main ? { kind: 'beat', id: main } : null;
    this.renderInspector();
    this.renderMain();
  }

  private setTypes(ids: string[], t: CardType) {
    if (this.readOnly) return;
    if (this.canvasLock) return this.lockedAttempt();
    const change = ids.some((id) => cardTypeOf(this.data, id) !== t);
    if (!change) return;
    this.record();
    setCardTypes(this.data, ids, t);
    this.changed();
  }

  /** Lane of a new beat: selected lane, lane of the selected beat, the lane filter, else the first. */
  private laneForNew(): string {
    return (this.sel?.kind === 'lane' && this.sel.id) || (this.sel?.kind === 'beat' && this.beat(this.sel.id)?.laneId) || this.laneFilter || this.data.lanes[0].id;
  }

  /**
   * The one way beats are deleted from the UI. Asks first when several cards, or a card with text,
   * a discussion, an image or a scene link would go (D-055); Ctrl+Z brings them back.
   */
  private async deleteBeatsAsk(ids: string[]) {
    if (this.readOnly || this.asking) return;
    const current = () => ids.map((id) => this.beat(id)).filter((b): b is Beat => !!b);
    const still = sameProjectStill();
    let list = current();
    if (!list.length) return;
    const rich = list.some((b) => b.text.trim() || b.comments.length || b.image || b.sceneId || moreScenes(this.data, b.id).length || hasLinks(this.data, b));
    if (list.length > 1 || rich) {
      const msg = () =>
        list.length > 1
          ? `Smazat ${list.length} ${list.length <= 4 ? 'kartičky' : 'kartiček'} ze všech pohledů Beat Boardu?\n\nVrátit je můžete pomocí Ctrl+Z.`
          : `Smazat kartičku „${list[0].title || 'Bez názvu'}“ i s jejím obsahem${hasLinks(this.data, list[0]) ? ' a vazbami' : ''} ze všech pohledů?\n\nVrátit ji můžete pomocí Ctrl+Z.`;
      this.asking = true; // one dialog at a time (Delete key repeat)
      try {
        // What the cards hold, not their places: a card a collaborator writes into while asking is asked about again (#575).
        const answer = await askDelete({
          now: () => {
            if (!still()) return null; // another project opened while asking
            list = current();
            return new Map(list.map((b) => [b.id, this.cardWork(b)]));
          },
          text: msg,
          labels: () => ({ ok: 'Smazat', cancel: 'Zrušit' }),
          readOnly: () => this.readOnly,
        });
        if (!goesOn(answer, (t) => this.showNotice(t))) return;
      } finally {
        this.asking = false;
      }
    }
    this.record();
    deleteBeats(
      this.data,
      list.map((b) => b.id).filter((id) => this.beat(id)),
    );
    this.sel = null;
    this.multi.clear();
    this.changed();
  }

  // ------------------------------------------------------------------ render

  private render() {
    this.renderToolbar();
    this.renderInspector();
    this.renderMain();
  }

  private renderMain() {
    this.syncLaneFilter();
    this.newCardFilter();
    if (this.statusFilterEl && this.statusFilterEl.value !== this.statusFilter) this.statusFilterEl.value = this.statusFilter;
    if (this.addActBtn) {
      const ep = !!this.season?.word();
      this.addActBtn.textContent = ep ? '+ Epizoda' : '+ Akt';
      this.addActBtn.title = ep ? 'Přidat epizodu na konec série' : 'Přidat akt na konec';
    }
    this.hlCache = undefined;
    this.renderHighlight();
    // A card / lane head focused by the keyboard keeps the focus across the redraw (its element stays, #598).
    const focused = this.focusedCard();
    const focusedHead = this.focusedLaneHead();
    // The cards in their order before the redraw: a focused card that is gone (deleted, undone, filtered
    // out) gives the focus to its neighbour – never to the page (G4).
    const order = focused ? this.shownCardIds() : [];
    this.keepEl = focused || focusedHead ? (document.activeElement as HTMLElement) : null;
    this.timelineHost.hidden = this.mode !== 'timeline';
    this.actsHost.hidden = this.mode !== 'acts';
    this.treatHost.hidden = this.mode !== 'treatment';
    this.canvas.el.hidden = this.mode !== 'canvas';
    if (this.mode === 'timeline') this.renderTimeline();
    else if (this.mode === 'acts') this.renderActs();
    else if (this.mode === 'treatment') this.renderTreatment();
    else this.canvas.render();
    this.keepEl = null;
    if (focused) this.refocusAfter(focused, order);
    else if (focusedHead) this.focusLaneHead(focusedHead);
    this.renderLoose();
    this.renderClear();
  }

  /** The focused card / lane head while the view is drawn anew. */
  private keepEl: HTMLElement | null = null;
  /** A key changes the focused card and its result is said on its own (Alt + an arrow, H). */
  private quiet = false;
  /** The focused card's new name and description, not given to it yet (see swapView). */
  private later: { el: HTMLElement; attrs: [string, string][] } | null = null;

  /**
   * `fresh` as the view's content, the focused card / lane head staying the very same element (#598, D-211) – a
   * new one is read whole again by screen readers. They read a changed name of the focused element too: after a
   * key whose result is said on its own, the card gets its new name when the focus leaves it (or at the next
   * redraw by anything else).
   */
  private swapView(view: HTMLElement, fresh: HTMLElement[]) {
    const el = this.keepEl;
    const { beat, id, laneHead } = el?.dataset ?? {};
    const sel = beat ? `.tl-beat[data-beat="${CSS.escape(beat)}"]` : id ? `.ab-card[data-id="${CSS.escape(id)}"]` : `.tl-lane-head[data-lane-head="${CSS.escape(laneHead ?? '')}"]`;
    const its = (el && fresh.map((x) => x.querySelector<HTMLElement>(sel)).find((x) => !!x)) || null;
    const names = this.quiet && !laneHead ? ['aria-label', 'aria-description'] : [];
    this.later = null;
    if (!swapKeeping(view, fresh, el, its, names) || !el || !its || !names.length) return;
    this.later = { el, attrs: names.map((n) => [n, its.getAttribute(n) ?? '']) };
    el.addEventListener('focusout', () => this.nameLater(el), { once: true });
  }

  /** The focused card's name put off by swapView. */
  private nameLater(el: HTMLElement) {
    if (this.later?.el !== el) return;
    for (const [n, v] of this.later.attrs) el.setAttribute(n, v);
    this.later = null;
  }

  /** `fn` changes the focused card and says the result itself. */
  private quietly(fn: () => void) {
    this.quiet = true;
    try {
      fn();
    } finally {
      this.quiet = false;
    }
  }

  /** The id of the timeline's / acts' card that has the focus (null = none). */
  private focusedCard(): string | null {
    const a = document.activeElement as HTMLElement | null;
    const card = a?.closest?.<HTMLElement>('.tl-beat, .ab-card');
    if (!card || card !== a || !(this.timelineHost.contains(card) || this.actsHost.contains(card))) return null;
    return card.dataset.beat ?? card.dataset.id ?? null;
  }

  /** The ids of the cards the timeline / acts show, in their order. */
  private shownCardIds(): string[] {
    const view = this.mode === 'timeline' ? this.timelineHost : this.mode === 'acts' ? this.actsHost : null;
    return [...(view?.querySelectorAll<HTMLElement>('.tl-beat, .ab-card') ?? [])].map((c) => c.dataset.beat ?? c.dataset.id ?? '');
  }

  /** The focus back on the card, else on the next shown one, else the previous one, else on the board. */
  private refocusAfter(id: string, order: string[]) {
    if (this.focusCard(id)) return;
    const i = order.indexOf(id);
    for (const other of [...order.slice(i + 1), ...order.slice(0, Math.max(0, i)).reverse()]) if (this.focusCard(other)) return;
    this.host.focus({ preventScroll: true });
  }

  /** The lane whose head (timeline / acts) has the focus. */
  private focusedLaneHead(): string | null {
    const a = document.activeElement as HTMLElement | null;
    if (!a?.matches?.('.tl-lane-head') || !(this.timelineHost.contains(a) || this.actsHost.contains(a))) return null;
    return a.dataset.laneHead ?? null;
  }

  private focusLaneHead(id: string) {
    const view = this.mode === 'timeline' ? this.timelineHost : this.mode === 'acts' ? this.actsHost : null;
    view?.querySelector<HTMLElement>(`.tl-lane-head[data-lane-head="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }

  /** Focuses a card of the timeline / acts (after a redraw, a move); false = not shown (filter, canvas). */
  private focusCard(id: string): boolean {
    const view = this.mode === 'timeline' ? this.timelineHost : this.mode === 'acts' ? this.actsHost : null;
    const el = view?.querySelector<HTMLElement>(`.tl-beat[data-beat="${CSS.escape(id)}"], .ab-card[data-id="${CSS.escape(id)}"]`);
    if (!el) return false;
    // Only the focus comes back – never a selection (Esc deselects and the card keeps the focus).
    this.refocusing = true;
    try {
      el.focus({ preventScroll: true });
    } finally {
      this.refocusing = false;
    }
    // Into view only after a key (a move by the arrows) – never on a collaborator's redraw (G4).
    if (performance.now() - this.keyAt < 1000) el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return true;
  }

  /**
   * A card of the timeline / acts for the keyboard and screen readers (#195): an option of its lane's / act's
   * list (a listbox puts screen readers into their focus mode, so the arrows reach the board), named with
   * what the card shows – in the story's order its place there instead of the script's time. One card of
   * the view is the tab stop (applyRoving); the arrows go between the cards.
   */
  private cardA11y(el: HTMLElement, b: Beat, place?: number) {
    el.tabIndex = -1;
    el.setAttribute('role', 'option');
    const lane = this.lane(b.laneId);
    const scene = sceneLabelOf(this.data, b, this.sceneLabels());
    const selected = this.sel?.kind === 'beat' && (this.sel.id === b.id || this.selectedBeats().has(b.id));
    const sq = place ? null : seqOfBeat(this.data, b);
    const when = (place ? `${place}. v ději` : `${fmtMin(b.start)}–${fmtMin(b.start + b.length)} min`) + (sq ? `, sekvence ${seqName(this.data.canvas.seq?.[sq])}${this.seqWords(sq)}` : '');
    const text = this.readText(b.text).replace(/\s+/g, ' ').trim();
    const tags = [tagsText(this.data, b, this.entities()), this.workText(b)].filter(Boolean).join(', ');
    el.setAttribute(
      'aria-label',
      `${CARD_TYPE_LABELS[cardTypeOf(this.data, b.id)]}: ${b.title || 'Bez názvu'}, linka ${lane?.name || 'Linka'}${tags ? `, ${tags}` : ''}, ${when}${scene ? `, ${scene}` : ''}${b.comments.length ? `, ${plural(b.comments.length, 'komentář', 'komentáře', 'komentářů')}` : ''}${text ? `. ${text.length > CARD_TEXT_SAID ? `${clipText(text, CARD_TEXT_SAID - 1).trimEnd()}…` : text}` : ''}`,
    );
    el.setAttribute('aria-selected', String(selected));
    // The description (G4): what the card's marks say (pace, a jump in the story, dimmed) and its keys –
    // never the tooltip, which would say the text a second time.
    const marks = [...el.querySelectorAll<HTMLElement>('.bb-pace, .tl-jump, .ab-jump, .tl-chrono-label, .ab-chrono-label')].map((m) => m.getAttribute('aria-label') ?? m.textContent ?? '');
    if (el.classList.contains('pace-notch')) marks.push(this.paceMark(b)?.title ?? '');
    if (el.classList.contains('dim')) marks.unshift('mimo zvýraznění'); // the reason is in the tooltip (#165)
    marks.push(this.readOnly ? 'Šipky: další kartička, Ctrl+Enter: menu' : `Šipky: další kartička, ${this.moveKeys()}: posun, H: hodnota příběhu, Ctrl+Enter: menu`);
    el.setAttribute('aria-description', marks.map((m) => m.trim().replace(/\.$/, '')).filter(Boolean).join('. '));
  }

  /** The keys of a card, for its tooltip (#195; screen readers hear them in its description). */
  private keysHint(): string {
    return this.readOnly ? 'Šipky: další kartička · Ctrl+Enter: menu' : `Šipky: další kartička · ${this.moveKeys()}: posun · Enter: upravit · H / Shift+H: hodnota příběhu · Ctrl+Enter (Shift+F10): menu`;
  }

  /** The keys that move a card here (#522): in the acts in the story's order only up / down (moveByKey). */
  private moveKeys(): string {
    return this.mode === 'acts' && this.byStory ? `Alt+${TEXT_ARROWS_V}` : 'Alt+šipky';
  }

  /** A lane's track / an act's list as the list of its cards for screen readers (#195). */
  private cardList(el: HTMLElement, name: string, orientation: 'horizontal' | 'vertical') {
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', name);
    el.setAttribute('aria-orientation', orientation);
  }

  /**
   * One tab stop per view (roving tabindex, #195): the selected card when shown, else the card the keyboard
   * was last on, else the first one. The other cards are reached by the arrows.
   */
  private applyRoving() {
    const cards = [...this.cardView()?.querySelectorAll<HTMLElement>('.tl-beat, .ab-card') ?? []];
    if (!cards.length) return;
    const idOf = (c: HTMLElement) => c.dataset.beat ?? c.dataset.id;
    const stop = (this.sel?.kind === 'beat' && cards.find((c) => idOf(c) === this.sel!.id)) || cards.find((c) => idOf(c) === this.roving) || cards[0];
    stop.tabIndex = 0;
  }

  /** The view of the cards that is shown (timeline / acts; null = the canvas). */
  private cardView(): HTMLElement | null {
    return this.mode === 'timeline' ? this.timelineHost : this.mode === 'acts' ? this.actsHost : null;
  }

  /** „Zrušit pořadí děje“ only while there is a chronology (it may come and go with any change). */
  private renderClear() {
    const b = this.toolbar.querySelector<HTMLElement>('.bb-chrono-clear');
    if (b) b.hidden = !hasChrono(this.data);
  }

  /** „Volné konce (N)“ (D-111): open setups still waiting for their payoff – shown only when there are some. */
  private renderLoose() {
    const n = looseEnds(this.data).length;
    const b = this.looseBtn;
    b.hidden = !n;
    const text = `Volné konce (${n})`;
    if (b.textContent !== text) {
      b.textContent = text;
      b.setAttribute('aria-label', text);
    }
  }

  private setMode(m: BeatBoardMode) {
    if (m === this.mode) return;
    if (this.mode === 'canvas') this.canvas.hide('mode');
    // Several selected cards are a canvas thing: the other views show the main one.
    if (m !== 'canvas' && this.multi.size > 1 && this.sel?.kind === 'beat') this.multi = new Set([this.sel.id]);
    this.data.view.mode = m;
    this.render();
    if (m === 'canvas') this.canvas.show(this.sel?.kind === 'beat' ? this.sel.id : null);
  }

  // ------------------------------------------------------------------ treatment view (#268)

  /** The board as prose: acts, sequences and each beat's title and synopsis (the lane filter applies). */
  private renderTreatment() {
    const t = buildTreatment({
      title: '',
      board: this.data,
      blocks: this.ctx.blocks,
      scenes: this.ctx.scenes,
      entities: this.entities(),
      laneId: this.laneFilter || undefined,
      research: this.ev.cites?.()?.project(),
    });
    const doc = h('article', 'tr-doc');
    doc.setAttribute('aria-label', 'Treatment');
    if (!t.beatCount)
      doc.append(h('p', 'tr-empty', this.laneFilter ? 'Tato linka zatím nemá žádné beaty.' : 'Zatím žádné beaty – přidejte je na časové ose, v aktech nebo na plátně.'));
    const sel = this.sel?.kind === 'beat' ? this.sel.id : '';
    for (const a of t.beatCount ? t.acts : []) {
      doc.append(h('h2', 'tr-act', a.name));
      if (!a.sequences.some((s) => s.beats.length)) doc.append(h('p', 'tr-none', 'Bez beatů'));
      for (const s of a.sequences) {
        if (!s.beats.length) continue;
        if (s.name !== null) doc.append(h('h3', 'tr-seq', s.name || 'Bez názvu'));
        for (const b of s.beats) {
          const p = beatParagraph(b, true, b.synopsis, t.research);
          p.tabIndex = -1;
          p.title = this.readOnly ? 'Kliknutím vyberete kartičku · šipky ↑ ↓: další beat' : 'Kliknutím vyberete kartičku · Enter: upravit v panelu · šipky ↑ ↓: další beat';
          if (b.id === sel) {
            p.classList.add('sel');
            p.setAttribute('aria-current', 'true');
          }
          doc.append(p);
        }
      }
    }
    const focused = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('.tr-beat')?.dataset.id;
    this.treatHost.replaceChildren(doc);
    // One tab stop: the selected beat's paragraph, else the one the keyboard was on, else the first.
    const paras = [...doc.querySelectorAll<HTMLElement>('.tr-beat')];
    const stop = paras.find((p) => p.dataset.id === sel) ?? paras.find((p) => p.dataset.id === focused) ?? paras[0];
    if (stop) stop.tabIndex = 0;
    const back = focused ? paras.find((p) => p.dataset.id === focused) : undefined;
    back?.focus({ preventScroll: true });
    // A card picked elsewhere (a scene, the coverage) is brought into view.
    if (sel && sel !== this.treatShown) doc.querySelector<HTMLElement>('.tr-beat.sel')?.scrollIntoView?.({ block: 'nearest' });
    this.treatShown = sel;
  }
  /** The selected card the treatment last showed (scrolled into view only when it changes). */
  private treatShown = '';

  /** ↑ ↓ Home End: the focus to the previous / next / first / last paragraph (never a selection). */
  private treatStep(e: KeyboardEvent): boolean {
    const paras = [...this.treatHost.querySelectorAll<HTMLElement>('.tr-beat')];
    const i = paras.indexOf((e.target as HTMLElement).closest<HTMLElement>('.tr-beat')!);
    if (i < 0) return false;
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? paras.length - 1 : i + (e.key === 'ArrowUp' ? -1 : 1);
    const to = paras[Math.max(0, Math.min(paras.length - 1, j))];
    for (const p of paras) p.tabIndex = p === to ? 0 : -1;
    to.focus();
    to.scrollIntoView?.({ block: 'nearest' });
    return true;
  }

  /** A click / Enter on a beat's paragraph selects its card (Enter also opens it in the inspector). */
  private onTreatPick(e: Event): boolean {
    const p = (e.target as HTMLElement).closest<HTMLElement>('.tr-beat');
    const id = p?.dataset.id;
    if (!id || !this.beat(id)) return false;
    if (!(this.sel?.kind === 'beat' && this.sel.id === id)) this.select({ kind: 'beat', id });
    if (e instanceof KeyboardEvent) this.focusInspector();
    return true;
  }

  private renderToolbar() {
    const t = this.toolbar;
    // The highlight's box is kept: a focused select / × in it keeps the focus across this render.
    const kept = this.hlBox.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    t.replaceChildren();
    const seg = h('div', 'group bb-seg');
    seg.setAttribute('role', 'group');
    for (const [m, label] of [
      ['timeline', 'Časová osa'],
      ['acts', this.season?.word() ? 'Epizody' : 'Akty'],
      ['canvas', 'Plátno'],
      ['treatment', 'Treatment'],
    ] as [BeatBoardMode, string][]) {
      const b = btn('btn', label);
      b.setAttribute('aria-pressed', String(this.mode === m));
      b.addEventListener('click', () => this.setMode(m));
      seg.append(b);
    }
    t.append(seg);
    if (this.mode === 'timeline' || this.mode === 'acts') {
      const og = h('div', 'group bb-seg bb-order');
      og.setAttribute('role', 'group');
      og.setAttribute('aria-label', 'Řadit');
      og.append(h('span', 'bb-order-label', 'Řadit:'));
      for (const [o, label, tip] of [
        ['script', 'podle scénáře', 'Kartičky v pořadí, jak je vypráví scénář'],
        ['story', 'podle děje', 'Kartičky v pořadí, v jakém se věci v příběhu stanou (flashbacky, nelineární vyprávění)'],
      ] as ['script' | 'story', string, string][]) {
        const b = btn('btn', label, tip);
        b.setAttribute('aria-pressed', String(this.order === o));
        b.addEventListener('click', () => this.setOrder(o));
        og.append(b);
      }
      t.append(og);
    }

    const add = h('div', 'group bb-add-group');
    const addBeat = btn('btn primary', '+ Beat', 'Přidat beat');
    addBeat.addEventListener('click', () => this.addBeatQuick());
    const addLaneBtn = btn('btn', '+ Linka', 'Přidat dějovou linku (postava, B-linka, gameplay …)');
    addLaneBtn.addEventListener('click', () => this.addLaneUI());
    const addActBtn = (this.addActBtn = btn('btn', '+ Akt', 'Přidat akt na konec'));
    addActBtn.addEventListener('click', () => {
      this.record();
      const a = addAct(this.data);
      this.nameEpisode(a);
      this.sel = { kind: 'act', id: a.id };
      this.changed();
      this.focusInspector();
    });
    const tpl = menuButton(btn('btn', 'Struktura ▾', 'Šablony struktury (tři akty, Save the Cat, Hrdinova cesta, videohra)'));
    tpl.addEventListener('click', () => this.showTemplateMenu(tpl));
    // A season (#361): a template would replace its episodes (and their scripts' links).
    tpl.hidden = !!this.season?.word();
    add.append(addBeat, addLaneBtn, addActBtn, tpl);
    t.append(add);

    {
      // In every view (#195): a filter left on from the acts or the canvas never hides cards unseen.
      const f = h('select', 'bb-field bb-lane-filter');
      f.setAttribute('aria-label', 'Zobrazit linku');
      this.laneFilterEl = f;
      this.laneFilterSig = '';
      this.syncLaneFilter();
      f.addEventListener('change', () => this.setLaneFilter(f.value));
      t.append(f);
      const sf = this.statusFilterSelect();
      if (sf) t.append(sf);
    }
    t.append(this.hlBox);
    kept?.focus();
    t.append(this.looseBtn);
    this.renderLoose();
    const cov = menuButton(btn('btn bb-coverage', 'Pokrytí ▾', 'Kartičky bez scény, scény bez kartičky, vytvoření chybějících scén a kartiček'));
    cov.addEventListener('click', () => this.showCoverage(cov));
    t.append(cov);
    if (this.mode === 'timeline' && !this.byStory) t.append(this.layerSelect());
    let clear: HTMLElement | null = null;
    if (this.byStory && !this.readOnly) {
      clear = btn('btn bb-chrono-clear', 'Zrušit pořadí děje', 'Vrátit pořadí děje všech kartiček podle scénáře (i se štítky)');
      clear.addEventListener('click', () => void this.clearChronoAsk());
      t.append(clear);
    }
    this.renderClear();
    t.append(h('span', 'spacer'));
    let zoom: HTMLElement | null = null;
    if (this.mode === 'timeline' && !this.byStory) {
      const z = (zoom = h('div', 'group'));
      const out = btn('btn', '−', 'Oddálit (Ctrl+kolečko)');
      out.addEventListener('click', () => this.zoomBy(1 / 1.3));
      const inn = btn('btn', '+', 'Přiblížit (Ctrl+kolečko)');
      inn.addEventListener('click', () => this.zoomBy(1.3));
      const fit = btn('btn', 'Vše', 'Celý příběh na šířku okna');
      fit.addEventListener('click', () => {
        this.setZoomPref(0);
        this.renderMain();
      });
      z.append(out, inn, fit);
      t.append(z);
    }
    const team = h('div', 'group');
    const split = btn('btn bb-split', 'Scénář vedle', 'Zobrazit scénář vedle Beat Boardu');
    split.hidden = !!this.season?.word(); // a season has no script (#361)
    split.addEventListener('click', () => this.ev.toggleSplit());
    const exp = btn('btn', 'Export pro tým', 'Uložit podklady s komentáři pro tým (.md)');
    exp.addEventListener('click', () => this.ev.exportTeam());
    team.append(split, exp);
    let outline: HTMLElement | null = null;
    let tr: HTMLElement | null = null;
    if (this.ev.exportOutline) {
      outline = btn(
        'btn',
        'Osnova',
        `Exportovat osnovu – akty, sekvence, beaty, synopse a strany scénáře do PDF nebo textu${this.mode === 'treatment' ? '' : ' (Ctrl+P = PDF)'}`,
      );
      outline.addEventListener('click', () => this.ev.exportOutline?.());
      team.append(outline);
    }
    if (this.ev.exportTreatment) {
      tr = btn(
        'btn bb-treat-export',
        'Treatment a bible',
        `Exportovat treatment a bibli příběhu – beaty jako próza, postavy, místa, dějové linky a jejich barvy do PDF nebo textu${this.mode === 'treatment' ? ' (Ctrl+P = PDF)' : ''}`,
      );
      tr.addEventListener('click', () => this.ev.exportTreatment?.());
      team.append(tr);
    }
    t.append(team);

    // „Další ▾“ (#291): the tools that do not fit the bar – the least used go first. Each keeps its name,
    // its shortcut (as the menu's hint) and its action; the bar still scrolls when even that is not enough.
    const item = (el: HTMLElement | null, items: () => MenuItem[]) => (el ? [{ el, items }] : []);
    const one = (label: string, run: () => void, hint?: string, disabled = false): MenuItem => ({ label, hint, disabled, action: run });
    const ro = this.readOnly;
    this.overflow = [
      ...item(tr, () => [one('Treatment a bible…', () => this.ev.exportTreatment?.(), this.mode === 'treatment' ? 'Ctrl+P' : undefined)]),
      ...item(outline, () => [one('Osnova…', () => this.ev.exportOutline?.(), this.mode === 'treatment' ? undefined : 'Ctrl+P')]),
      ...item(exp, () => [one('Export pro tým…', () => this.ev.exportTeam())]),
      ...item(split, () => [one(`${split.getAttribute('aria-pressed') === 'true' ? '✓ ' : ''}Scénář vedle`, () => this.ev.toggleSplit())]),
      ...item(zoom, () => [
        one('Oddálit', () => this.zoomBy(1 / 1.3), 'Ctrl+kolečko'),
        one('Přiblížit', () => this.zoomBy(1.3), 'Ctrl+kolečko'),
        one('Celý příběh na šířku okna', () => {
          this.setZoomPref(0);
          this.renderMain();
        }),
      ]),
      ...item(clear, () => [one('Zrušit pořadí děje…', () => void this.clearChronoAsk(), undefined, this.readOnly)]),
      ...item(cov, () => [{ label: 'Pokrytí scénáře', submenu: this.coverageItems() }]),
      ...item(tpl, () => [{ label: 'Struktura', disabled: ro, submenu: ro ? undefined : this.templateItems() }]),
      ...item(addActBtn, () => [one(this.season?.word() ? '+ Epizoda' : '+ Akt', () => addActBtn.click(), undefined, ro)]),
      ...item(addLaneBtn, () => [one('+ Linka', () => this.addLaneUI(), undefined, ro)]),
    ];
    const more = menuButton(btn('btn bb-more', 'Další ▾', 'Nástroje, které se do lišty nevešly'));
    more.addEventListener('click', () => {
      const r = more.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 4, this.moreItems(), { opener: more, label: 'Další nástroje' });
    });
    t.append(more);
    this.moreBtn = more;
    this.fitToolbar();
    // The bar's width (window, split view) and the tools' own (a highlight's chip, „Volné konce“) change.
    if (!this.fitObserver && typeof ResizeObserver !== 'undefined') {
      this.fitObserver = new ResizeObserver(() => this.fitToolbar());
      this.fitObserver.observe(t);
      const bar = t.closest<HTMLElement>('.bar-ctx');
      if (bar) this.fitObserver.observe(bar);
    }
  }

  /**
   * Hides the tools that do not fit the context bar into „Další ▾“ (#291), the least used first; all are
   * shown again when they fit. Only where the bar scrolls (the context bar) – the board's own bar wraps.
   */
  private fitToolbar() {
    const more = this.moreBtn;
    if (!more) return;
    const bar = this.toolbar.closest<HTMLElement>('.bar-ctx');
    // Read before anything is hidden (a hidden element may lose the focus at once).
    const active = document.activeElement;
    // Its own mark (never `hidden`: „Zrušit pořadí děje“ and „Volné konce“ hide themselves when there is
    // nothing to do – such a tool is neither shown nor offered in the menu).
    for (const o of this.overflow) o.el.removeAttribute('data-overflow');
    more.hidden = true;
    // Not shown (another workspace): measured when it is shown again (the observer).
    if (!bar || !bar.clientWidth || !this.toolbar.getClientRects().length) return;
    const over = () => bar.scrollWidth > bar.clientWidth + 1;
    if (over()) {
      more.hidden = false;
      for (const o of this.overflow) {
        if (o.el.hidden) continue;
        o.el.setAttribute('data-overflow', '');
        if (!over()) break;
      }
    }
    // A focused tool that went into the menu: the focus to „Další ▾“ (never lost on the page); a focused
    // „Další ▾“ no longer needed: the focus to the last tool it held, now back in the bar.
    if (this.overflow.some((o) => o.el.hasAttribute('data-overflow') && o.el.contains(active))) more.focus({ preventScroll: true });
    // „Další ▾“ hidden only while measured: it keeps the focus (a browser may drop it from a hidden element).
    else if (active === more && !more.hidden) {
      if (document.activeElement !== more) more.focus({ preventScroll: true });
    } else if (active === more && more.hidden) {
      const back = this.overflow.find((o) => !o.el.hidden && !o.el.hasAttribute('data-overflow'));
      (back?.el.matches('button') ? back.el : back?.el.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
    }
  }

  /** The tools in „Další ▾“ as menu items – the command palette offers them like the bar's buttons (#302). */
  overflowItems(): MenuItem[] {
    return this.moreItems();
  }

  /** A new column of a season is an episode (#361): „Epizoda N“ by its place. */
  private nameEpisode(a: StoryAct) {
    if (this.season?.word()) a.name = `Epizoda ${this.data.acts.indexOf(a) + 1}`;
  }

  /** The selected card (#361: its linked card from the palette); null = none. */
  selectedBeatId(): string | null {
    return this.sel?.kind === 'beat' ? this.sel.id : null;
  }

  /** A card whose menu Ctrl+Enter would open (selected and shown in this view) – for the command palette. */
  canCardMenu(): boolean {
    return this.mode !== 'treatment' && this.sel?.kind === 'beat';
  }

  /** The selected card's menu (Ctrl+Enter, Shift+F10) – from the command palette; false = no card shown. */
  cardMenu(): boolean {
    return this.openCardMenuByKey();
  }

  /** „Další ▾“: the tools moved there, in the bar's order (one hidden on its own is not offered). */
  private moreItems(): MenuItem[] {
    const hidden = this.overflow.filter((o) => o.el.hasAttribute('data-overflow') && !o.el.hidden);
    hidden.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return hidden.flatMap((o) => o.items());
  }

  // ------------------------------------------------------------------ timeline view

  /**
   * The timeline scale is a device preference (D-089). A project saved by an older version may carry
   * one: it applies until this device sets its own; the project's value is never written any more.
   */
  /** Set while this board writes the scale itself (it renders on its own then). */
  private ownZoom = false;
  private setZoomPref(v: number) {
    this.ownZoom = true;
    try {
      setSetting('timelineZoom', v);
    } finally {
      this.ownZoom = false;
    }
  }

  private zoomPref(): number {
    const d = getSetting('timelineZoom');
    return d >= 0 ? d : this.data.view.zoom;
  }

  private zoom(): number {
    const z = this.zoomPref();
    if (z) return clamp(z, MIN_ZOOM, MAX_ZOOM);
    const w = (this.timelineHost.clientWidth || this.host.clientWidth || 900) - HEAD_W - 40;
    return clamp(w / Math.max(1, totalLength(this.data)), MIN_ZOOM, MAX_ZOOM);
  }

  private zoomBy(f: number, anchorX?: number) {
    this.zoomTo(this.zoom() * f, anchorX);
  }

  /** Two fingers on the timeline scale its time axis (D-089); the base is taken when the pinch starts. */
  private pinchBase = 1;
  private attachTimelinePinch() {
    // Ctrl + wheel. On the host: the scroller may stay from a drawing in the other order (swapView).
    this.timelineHost.addEventListener(
      'wheel',
      (e) => {
        if ((!e.ctrlKey && !e.metaKey) || this.byStory || !this.scroll) return;
        e.preventDefault();
        this.zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - this.scroll.getBoundingClientRect().left);
      },
      { passive: false },
    );
    attachPinch(this.timelineHost, {
      get: () => {
        this.pinchBase = this.zoom();
        return 1;
      },
      set: (f, x) => this.zoomTo(this.pinchBase * f, this.scroll ? x - this.scroll.getBoundingClientRect().left : undefined),
    });
  }

  private zoomTo(z: number, anchorX?: number) {
    const sc = this.scroll;
    const z0 = this.zoom();
    const z1 = clamp(z, MIN_ZOOM, MAX_ZOOM);
    const ax = anchorX ?? (sc ? sc.clientWidth / 2 : 0);
    const t = sc ? (sc.scrollLeft + ax - HEAD_W) / z0 : 0;
    this.setZoomPref(z1);
    this.renderMain();
    if (this.scroll) this.scroll.scrollLeft = Math.max(0, t * z1 + HEAD_W - ax);
  }

  private renderTimeline() {
    if (this.byStory) {
      this.renderChronoTimeline();
      this.applyRoving();
      return;
    }
    this.timelineHost.classList.remove('is-chrono');
    this.paceCache = null; // also while dragging (no renderMain then)
    const z = this.zoom();
    const total = totalLength(this.data);
    const width = total * z + 40;
    const prev = this.scroll;
    const keep = prev ? { l: prev.scrollLeft, t: prev.scrollTop } : null;
    const ro = this.readOnly;

    let sc = h('div', 'tl-scroll');
    const canvas = h('div', 'tl-canvas');
    canvas.style.width = `${HEAD_W + width}px`;
    const ranges = actRanges(this.data);

    // Ruler
    const steps = [0.5, 1, 2, 5, 10, 15, 30, 60];
    const step = steps.find((s) => s * z >= 56) ?? 60;
    const top = h('div', 'tl-top');
    const ruler = this.row('tl-ruler', h('span', 'tl-head-label', 'min'));
    const rt = ruler.querySelector<HTMLElement>('.tl-track')!;
    for (let t = 0; t <= total + 0.001; t += step) {
      const tick = h('span', 'tl-tick', fmtMin(t));
      tick.style.left = `${t * z}px`;
      rt.append(tick);
    }
    // Playhead (#162): the handle in the ruler is the slider; the line runs over the whole timeline.
    const phFocused = !!(document.activeElement as HTMLElement | null)?.classList.contains('tl-ph');
    this.playhead = clampTime(this.data, this.playhead);
    this.spansCache = scriptTimeline(this.ctx.blocks, this.ctx.scenes, this.ctx.pageSize, total);
    const ph = h('div', 'tl-ph');
    ph.tabIndex = 0;
    ph.setAttribute('role', 'slider');
    ph.setAttribute('aria-label', 'Playhead – ukazatel místa v příběhu');
    ph.setAttribute('aria-valuemin', '0');
    ph.setAttribute('aria-valuemax', String(total));
    ph.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight PageUp PageDown Home End Enter');
    ph.title = 'Playhead (ukazatel místa v příběhu): táhněte v pravítku, šipky ±0,5 min (Shift ±5), PageUp / PageDown = předchozí / další kartička, Enter = vybrat kartičku';
    ph.addEventListener('keydown', (e) => this.onPlayheadKey(e));
    rt.append(ph);
    // Acts
    const actsRow = this.row('tl-acts', h('span', 'tl-head-label', 'Akty'));
    const at = actsRow.querySelector<HTMLElement>('.tl-track')!;
    const paces = this.ctx.scenes.length ? actPaces(this.data, this.ctx.scenes, this.times(), this.paceIdx()) : [];
    for (const r of ranges) {
      const a = h('div', 'tl-act' + (this.sel?.kind === 'act' && this.sel.id === r.act.id ? ' selected' : ''));
      a.dataset.act = String(r.index);
      a.style.left = `${r.start * z}px`;
      a.style.width = `${r.act.length * z}px`;
      a.style.setProperty('--c', r.act.color);
      a.append(h('span', 'tl-act-name', r.act.name || `Akt ${r.index + 1}`));
      // The act's assignment and status (#348, D-174) on its bar as on the cards (#525).
      const work = this.markChipsOf(actKey(r.act.id));
      if (work) a.append(work);
      a.append(h('span', 'tl-act-time', `${fmtMin(r.start)}–${fmtMin(r.end)}`));
      const ap = paces[r.index];
      if (ap) a.append(this.actPaceEl(ap.real, ap.over, 'tl-act-real'));
      const words = this.markWordsOf(actKey(r.act.id));
      if (words) a.append(h('span', 'bb-sr', `, ${words}`));
      a.title = `${r.act.name} · ${fmtMin(r.act.length)} min${ap ? ` · ${this.actPaceText(ap.real, ap.plan, ap.over)}` : ''}${words ? ` · ${words}` : ''} – kliknutím upravíte, tažením za pravý okraj změníte délku`;
      if (!ro) {
        const edge = h('span', 'tl-act-edge');
        edge.dataset.act = String(r.index);
        a.append(edge);
      }
      at.append(a);
    }
    top.append(ruler, actsRow, this.seqRow(z));
    const heat = this.heatRow(step);
    if (heat) top.append(heat);
    top.append(this.playheadBar());
    canvas.append(top);
    const line = h('div', 'tl-ph-line');
    line.setAttribute('aria-hidden', 'true');
    canvas.append(line);

    const actLines = (track: HTMLElement) => {
      for (const r of ranges.slice(1)) {
        const l = h('span', 'tl-actline');
        l.setAttribute('aria-hidden', 'true'); // inside a lane's listbox only its cards count
        l.style.left = `${r.start * z}px`;
        track.append(l);
      }
    };

    // Lanes (a lane hidden by the filter is left out, #195)
    for (const lane of this.data.lanes) {
      if (!this.laneShown(lane.id)) continue;
      const head = h('button', 'tl-lane-head' + (this.sel?.kind === 'lane' && this.sel.id === lane.id ? ' selected' : ''));
      head.type = 'button';
      head.dataset.laneHead = lane.id;
      head.style.setProperty('--c', lane.color);
      head.append(h('span', 'tl-lane-dot'), h('span', 'tl-lane-name', lane.name || 'Linka'));
      head.title = 'Kliknutím upravíte linku';
      const row = this.row('tl-lane', head);
      row.dataset.lane = lane.id;
      const track = row.querySelector<HTMLElement>('.tl-track')!;
      this.cardList(track, `Linka ${lane.name || 'Linka'}`, 'horizontal');
      actLines(track);
      // Overlapping beats are stacked in sub-rows (the lane grows), so none hides another.
      const ends: number[] = [];
      // The status filter hides cards here as on the acts (#525) – they take no sub-row either.
      const laneBeats = this.data.beats.filter((x) => x.laneId === lane.id && this.statusShown(x)).sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
      for (const b of laneBeats) {
        const end = b.start + Math.max(b.length, 16 / z);
        let r = ends.findIndex((e) => e <= b.start + 1e-6);
        if (r === -1) r = ends.push(end) - 1;
        else ends[r] = end;
        const el = this.beatEl(b, z);
        el.style.top = `${8 + r * (BEAT_H + 4)}px`;
        track.append(el);
      }
      // While dragging, lanes never shrink – otherwise the rows below would jump under the pointer.
      let laneH = 16 + Math.max(1, ends.length) * (BEAT_H + 4) - 4;
      if (this.drag) laneH = Math.max(laneH, this.dragLaneH.get(lane.id) ?? 0);
      this.dragLaneH.set(lane.id, laneH);
      track.style.minHeight = `${laneH}px`;
      canvas.append(row);
    }
    if (!ro) {
      const addRow = this.row('tl-addlane', btn('btn small-btn', '+ Linka', 'Přidat linku'));
      addRow.querySelector('button')!.addEventListener('click', () => this.addLaneUI());
      canvas.append(addRow);
    }

    // The script along the timeline
    const scriptHead = h('span', 'tl-head-label', 'Scénář');
    if (this.ctx.scenes.length) {
      const real = this.times().total;
      const over = runsOver(real, total);
      const sum = h('span', 'tl-script-sum' + (over ? ' over' : ''), `${over ? '▲ ' : ''}${fmtMin(real)} / ${fmtMin(total)} min`);
      sum.title = `Scénář má odhadem ${fmtMin(real)} min (1 strana = 1 min), plán ${fmtMin(total)} min${over ? ' – scénář je delší než plán' : ''}. Scény jsou na ose přepočtené na délku plánu.`;
      scriptHead.append(sum);
    }
    const scriptRow = this.row('tl-script', scriptHead);
    const st = scriptRow.querySelector<HTMLElement>('.tl-track')!;
    actLines(st);
    const linked = new Set(this.data.beats.flatMap((b) => scenesOfBeat(this.data, b)));
    for (const span of scriptTimeline(this.ctx.blocks, this.ctx.scenes, this.ctx.pageSize, total)) {
      const s = h('button', 'tl-scene' + (linked.has(span.scene.id) ? ' linked' : ''));
      s.type = 'button';
      s.dataset.scene = span.scene.id;
      s.style.left = `${span.start * z}px`;
      s.style.width = `${Math.max(2, span.length * z - 2)}px`;
      s.textContent = span.length * z > 34 ? `${span.scene.label} ${span.scene.location}` : span.scene.label;
      s.title = `${span.scene.label}. ${span.scene.heading}\nve scénáři ${fmtMin(span.realStart)}–${fmtMin(span.realStart + span.realLength)} min (1 strana = 1 min)${linked.has(span.scene.id) ? '\npropojeno s beatem' : ''}`;
      s.addEventListener('click', () => {
        this.setPlayhead(span.start, true);
        this.ev.openScene(span.scene.id);
      });
      s.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, [
          { label: 'Otevřít ve scénáři', action: () => this.ev.openScene(span.scene.id) },
          ...revealMenu({ kind: 'scene', id: span.scene.id }, ['beats', 'editor']),
        ], { label: `Scéna ${span.scene.label}` });
      });
      st.append(s);
    }
    canvas.append(scriptRow);

    sc.append(canvas);
    if (!this.data.beats.length) {
      sc.append(
        h(
          'div',
          'tl-hint',
          ro
            ? 'Beat Board je prázdný.'
            : 'Dvojklikem do řádku linky přidáte beat. Beaty přetahujte v čase i mezi linkami, délku měňte tažením za okraj. Struktura ▾ nabízí šablony (tři akty, Save the Cat, Hrdinova cesta, videohra). Z klávesnice: Tab na kartičky, šipky mezi nimi, Alt+šipky posun, Enter úprava, H / Shift+H hodnota příběhu, Ctrl+Enter (Shift+F10) menu kartičky.',
        ),
      );
    }
    this.swapView(this.timelineHost, [sc]);
    sc = this.timelineHost.querySelector<HTMLDivElement>('.tl-scroll')!;
    this.scroll = sc;
    if (keep) {
      sc.scrollLeft = keep.l;
      sc.scrollTop = keep.t;
    }
    this.updatePlayhead();
    if (phFocused) sc.querySelector<HTMLElement>('.tl-ph')?.focus({ preventScroll: true });
    this.applyRoving();
  }

  // ------------------------------------------------------------------ the story's chronology (#167)

  /**
   * The timeline „podle děje“: one place per card in the order things happen in the story's world, the
   * lanes stay as rows. No time axis – no ruler, acts, playhead, layer or script row.
   */
  private renderChronoTimeline() {
    this.paceCache = null;
    const prev = this.scroll;
    const keep = prev ? { l: prev.scrollLeft, t: prev.scrollTop } : null;
    const ro = this.readOnly;
    const order = chronoOrder(this.data);
    const place = new Map(order.map((x, i) => [x.id, i]));
    const told = new Map(sortBeats(this.data, this.data.beats).map((x, i) => [x.id, i + 1]));
    const jumps = chronoJumps(this.data);

    let sc = h('div', 'tl-scroll tl-chrono');
    const canvas = h('div', 'tl-canvas');
    canvas.style.width = `${HEAD_W + order.length * SLOT + 40}px`;
    const top = h('div', 'tl-top');
    const ruler = this.row('tl-ruler tl-chrono-ruler', h('span', 'tl-head-label', 'Děj'));
    const rt = ruler.querySelector<HTMLElement>('.tl-track')!;
    for (let i = 0; i < order.length; i++) {
      const tick = h('span', 'tl-tick', `${i + 1}.`);
      tick.style.left = `${i * SLOT}px`;
      rt.append(tick);
    }
    top.append(ruler);
    canvas.append(top);

    for (const lane of this.data.lanes) {
      if (!this.laneShown(lane.id)) continue;
      const head = h('button', 'tl-lane-head' + (this.sel?.kind === 'lane' && this.sel.id === lane.id ? ' selected' : ''));
      head.type = 'button';
      head.dataset.laneHead = lane.id;
      head.style.setProperty('--c', lane.color);
      head.append(h('span', 'tl-lane-dot'), h('span', 'tl-lane-name', lane.name || 'Linka'));
      head.title = 'Kliknutím upravíte linku';
      const row = this.row('tl-lane', head);
      row.dataset.lane = lane.id;
      const track = row.querySelector<HTMLElement>('.tl-track')!;
      this.cardList(track, `Linka ${lane.name || 'Linka'}`, 'horizontal');
      for (const b of order) if (b.laneId === lane.id && this.statusShown(b)) track.append(this.chronoEl(b, place.get(b.id)!, told.get(b.id) ?? 0, jumps.get(b.id)));
      track.style.minHeight = `${16 + BEAT_H}px`;
      canvas.append(row);
    }
    sc.append(canvas);
    if (!this.data.beats.length) sc.append(h('div', 'tl-hint', ro ? 'Beat Board je prázdný.' : 'Beat Board je prázdný. Kartičky přidáte tlačítkem + Beat.'));
    // The help stays above the places (never scrolled away or cut by the window's width).
    const help = h('div', 'tl-chrono-help muted small');
    if (!ro) help.append(h('p', '', `${hasChrono(this.data) ? '' : 'Zatím ve stejném pořadí jako scénář. '}Přetažením do strany nebo klávesami Alt+${TEXT_ARROWS} určíte, kdy se to v příběhu stane; místo ve scénáři zůstává.`));
    else if (!hasChrono(this.data)) help.append(h('p', '', 'Zatím ve stejném pořadí jako scénář.'));
    help.append(h('p', '', `${JUMP_TEXT.back.mark} ${JUMP_TEXT.back.text} · ${JUMP_TEXT.forward.mark} ${JUMP_TEXT.forward.text} – vůči vyprávění scénáře`));
    this.timelineHost.classList.add('is-chrono');
    this.swapView(this.timelineHost, [help, sc]);
    sc = this.timelineHost.querySelector<HTMLDivElement>('.tl-scroll')!;
    this.scroll = sc;
    if (keep) {
      sc.scrollLeft = keep.l;
      sc.scrollTop = keep.t;
    }
  }

  /** A card at its place `i` of the chronology (the card of the timeline, without its time handles). */
  private chronoEl(b: Beat, i: number, told: number, jump: ChronoJump | undefined): HTMLElement {
    const w = SLOT - 8;
    // The scale that makes the card one place wide: the title, icon and pace mark fit as on the timeline.
    const el = this.beatEl(b, w / Math.max(b.length, 0.01));
    el.querySelectorAll('.tl-h').forEach((x) => x.remove());
    el.classList.add('tl-chrono-card');
    el.style.left = `${i * SLOT}px`;
    el.style.width = `${w}px`;
    el.style.top = '8px';
    if (jump) {
      el.querySelector('.tl-beat-title')!.prepend(this.jumpMark(jump, 'tl-jump'));
      el.classList.add('jump');
    }
    const label = chronoLabel(this.data, b.id);
    if (label) {
      let meta = el.querySelector('.tl-beat-meta');
      if (meta) meta.prepend('  ');
      else el.querySelector('.tl-beat-title')!.after((meta = h('span', 'tl-beat-meta')));
      meta.prepend(h('span', 'tl-chrono-label', label));
    }
    this.cardA11y(el, b, i + 1);
    el.title = `V ději ${i + 1}. · ve scénáři ${told}.${jump ? ` · ${JUMP_TEXT[jump].text}` : ''}${label ? ` · ${label}` : ''}\n${el.title}`;
    return el;
  }

  /** The acts „podle děje“: one list in the order of the story's world, each card with the act it is told in. */
  private renderChronoActs() {
    this.paceCache = null;
    const ro = this.readOnly;
    const keep = this.actsHost.querySelector<HTMLElement>('.ab-list')?.scrollTop ?? 0;
    const order = chronoOrder(this.data);
    const told = new Map(sortBeats(this.data, this.data.beats).map((x, i) => [x.id, i + 1]));
    const jumps = chronoJumps(this.data);
    const ranges = actRanges(this.data);
    const shown = order.filter((b) => this.laneVisible(b));
    const cols = h('div', 'ab-cols ab-chrono');
    const col = h('section', 'ab-col');
    const head = h('div', 'ab-col-head');
    const n = shown.length;
    head.append(
      h('strong', '', 'Děj – v pořadí, v jakém se stane'),
      h('span', 'muted small', `${n} ${n === 1 ? 'beat' : n >= 2 && n <= 4 ? 'beaty' : 'beatů'}${hasChrono(this.data) ? '' : ' · zatím ve stejném pořadí jako scénář'}`),
      h('span', 'muted small', `${JUMP_TEXT.back.mark} ${JUMP_TEXT.back.text} · ${JUMP_TEXT.forward.mark} ${JUMP_TEXT.forward.text}${ro ? '' : ` · pořadí změníte přetažením nebo klávesami Alt+${TEXT_ARROWS_V}`}`),
    );
    const list = h('div', 'ab-list');
    this.cardList(list, 'Děj – v pořadí, v jakém se stane', 'vertical');
    list.dataset.chrono = '1';
    list.dataset.empty = 'Žádné beaty.';
    const place = new Map(order.map((x, i) => [x.id, i + 1]));
    for (const b of shown) {
      const card = this.cardEl(b);
      const title = card.querySelector('.ab-title')!;
      const j = jumps.get(b.id);
      if (j) {
        title.prepend(this.jumpMark(j, 'ab-jump'));
        card.classList.add('jump');
      }
      title.prepend(h('span', 'ab-chrono-no', `${place.get(b.id)}.`));
      const foot = card.querySelector('.ab-foot')!;
      const r = ranges[actIndexAt(this.data, b.start)];
      if (r) {
        const chip = h('span', 'ab-actchip', r.act.name || `Akt ${r.index + 1}`);
        chip.style.setProperty('--c', r.act.color);
        chip.title = `Ve scénáři: ${told.get(b.id)}. kartička, ${r.act.name || `Akt ${r.index + 1}`}`;
        foot.prepend(chip);
      }
      const label = chronoLabel(this.data, b.id);
      if (label) card.querySelector('.ab-title')!.after(h('p', 'ab-chrono-label', label));
      this.cardA11y(card, b, place.get(b.id));
      list.append(card);
    }
    col.append(head, list);
    cols.append(col);
    this.swapView(this.actsHost, [cols]);
    this.actsHost.querySelector('.ab-list')!.scrollTop = keep;
  }

  /** „Zrušit pořadí děje“: every card back to the order of the script (asks – Ctrl+Z brings it back). */
  private async clearChronoAsk() {
    if (this.readOnly || this.asking) return;
    if (this.canvasLock) return this.lockedAttempt();
    const still = sameProjectStill();
    this.asking = true;
    try {
      if (!(await ask('Vrátit pořadí děje všech kartiček podle scénáře?\n\nŠtítky v ději se smažou. Vrátit to můžete pomocí Ctrl+Z.', { ok: 'Zrušit pořadí děje', cancel: 'Ponechat' }))) return;
    } finally {
      this.asking = false;
    }
    // Another project opened while asking: its chronology is not the one the user meant.
    if (!still()) return this.showNotice(OTHER_PROJECT);
    if (this.readOnly) return this.showNotice(NOW_READONLY);
    if (this.canvasLock) return this.lockedAttempt();
    if (this.chronoEdit(() => clearChrono(this.data))) this.showNotice('Pořadí děje je zase podle scénáře.');
  }

  // ------------------------------------------------------------------ playhead and layer (#162)

  /** Puts the playhead in the editor's scene (the Beat Board opens / comes back: main.ts). */
  followScene(sceneId: string | undefined) {
    // The same scene as last time: the playhead the user may have set by hand stays.
    if (!sceneId || sceneId === this.followed) return;
    this.followed = sceneId;
    const t = timeOfScene(scriptTimeline(this.ctx.blocks, this.ctx.scenes, this.ctx.pageSize, totalLength(this.data)), sceneId);
    if (t === null) return;
    this.setPlayhead(t, false);
    // The Beat Board is shown right after this call (main.ts): scroll once it has its size.
    requestAnimationFrame(() => this.revealPlayhead());
  }

  /** Moves the playhead; `announce` = tell screen readers (moves not made on the focused slider). */
  private setPlayhead(t: number, announce: boolean) {
    this.playhead = clampTime(this.data, t);
    this.updatePlayhead();
    if (announce) this.announcePlayhead();
  }

  private announcePlayhead() {
    const t = this.playhead;
    this.phLive.textContent = `Playhead: ${playheadText(this.data, t, spanAt(this.spansCache, t), this.shownAt(t))}`;
  }

  /** Line, handle, readout and the cards under the playhead – without rendering the timeline again. */
  private updatePlayhead() {
    const sc = this.scroll;
    if (!sc || this.mode !== 'timeline') return;
    const z = this.zoom();
    const t = this.playhead;
    const span = spanAt(this.spansCache, t);
    const under = this.shownAt(t);
    const cell = this.heatCache?.cells.find((c, i, all) => t >= c.start && (t < c.end || i === all.length - 1));
    const text = playheadText(this.data, t, span, under) + (cell && this.heatCache ? ` · ${this.heatCache.what}: ${cell.text}` : '');
    sc.style.setProperty('--tl-w', `${sc.clientWidth}px`);
    const ph = sc.querySelector<HTMLElement>('.tl-ph');
    if (ph) {
      ph.style.left = `${t * z}px`;
      ph.setAttribute('aria-valuenow', String(t));
      ph.setAttribute('aria-valuetext', text);
    }
    const line = sc.querySelector<HTMLElement>('.tl-ph-line');
    if (line) line.style.left = `${HEAD_W + t * z}px`;
    const read = sc.querySelector<HTMLElement>('.tl-ph-text');
    if (read) {
      read.textContent = text;
      read.title = text;
    }
    const open = sc.querySelector<HTMLButtonElement>('.tl-ph-open');
    if (open) {
      open.disabled = !span;
      open.title = span ? `Otevřít scénu ${span.scene.label}. ${span.scene.heading} v editoru` : 'Na tomto místě není žádná scéna scénáře';
    }
    const pick = sc.querySelector<HTMLButtonElement>('.tl-ph-pick');
    if (pick) {
      pick.disabled = !under.length;
      pick.title = under.length ? `Vybrat kartičku „${under[0].title || 'Bez názvu'}“` : 'Pod playheadem není žádná kartička';
    }
    const ids = new Set(under.map((x) => x.id));
    for (const el of sc.querySelectorAll<HTMLElement>('.tl-beat')) el.classList.toggle('at-ph', ids.has(el.dataset.beat!));
  }

  /** The readout under the acts: where the playhead is, and what to do there. */
  private playheadBar(): HTMLElement {
    const phLabel = h('span', 'tl-head-label', 'Playhead');
    phLabel.title = 'Playhead – ukazatel místa v příběhu';
    const row = this.row('tl-phbar', phLabel);
    const track = row.querySelector<HTMLElement>('.tl-track')!;
    const read = h('div', 'tl-ph-read');
    const text = h('span', 'tl-ph-text');
    const open = btn('btn small-btn tl-ph-open', 'Otevřít scénu');
    open.addEventListener('click', () => {
      const span = spanAt(this.spansCache, this.playhead);
      if (span) this.ev.openScene(span.scene.id);
    });
    const pick = btn('btn small-btn tl-ph-pick', 'Vybrat kartičku');
    pick.addEventListener('click', () => this.pickAtPlayhead());
    read.append(text, open, pick);
    track.append(read);
    return row;
  }

  private pickAtPlayhead() {
    const first = this.shownAt(this.playhead)[0];
    if (first) this.select({ kind: 'beat', id: first.id });
  }

  private onPlayheadKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      this.pickAtPlayhead();
      return;
    }
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    // Keys that would act on the selected card (delete, move) stay on the slider; Ctrl+Z / Y go on.
    if (e.key === 'Delete' || e.key === 'Backspace' || (mod && /^Arrow/.test(e.key))) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const t = keyTime(this.data, this.playhead, e.key, e.shiftKey);
    if (t === null || mod) return;
    e.preventDefault();
    e.stopPropagation();
    // The focused slider tells screen readers itself (aria-valuetext) – no second announcement.
    this.setPlayhead(t, false);
    this.revealPlayhead();
  }

  /** Scrolls the timeline so the playhead stays in view. */
  private revealPlayhead() {
    const sc = this.scroll;
    if (!sc) return;
    // The chronology has no playhead: the selected card's place is brought into view instead.
    const i = this.byStory && this.sel?.kind === 'beat' ? chronoOrder(this.data).findIndex((x) => x.id === this.sel!.id) : -1;
    if (this.byStory && i < 0) return;
    const x = this.byStory ? HEAD_W + i * SLOT + SLOT / 2 : HEAD_W + this.playhead * this.zoom();
    const left = sc.scrollLeft + HEAD_W + 24;
    const right = sc.scrollLeft + sc.clientWidth - 24;
    if (x < left) sc.scrollLeft = Math.max(0, x - HEAD_W - 24);
    else if (x > right) sc.scrollLeft = x - sc.clientWidth + 24;
  }

  /** Click / drag in the ruler (mouse, pen, touch) moves the playhead. */
  private onRulerDown(e: PointerEvent) {
    e.preventDefault();
    // Grabbing the handle keeps its offset (no jump by the width of a finger); elsewhere it jumps there.
    const grab = (e.target as HTMLElement).closest('.tl-ph') ? this.playhead - this.timeAt(e.clientX) : 0;
    const at = (ev: PointerEvent) => this.setPlayhead(Math.round((this.timeAt(ev.clientX) + grab) * 10) / 10, false);
    if (!grab) at(e);
    this.scroll?.querySelector<HTMLElement>('.tl-ph')?.focus({ preventScroll: true });
    // Only the pointer that started (a second finger of a pinch does not move the playhead).
    const move = (ev: PointerEvent) => {
      if (ev.pointerId === e.pointerId) at(ev);
    };
    // No live announcement after the drag: the focused slider reads its own value (no double reading).
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  /** „Vrstva“ in the timeline toolbar: none / density / a character / pace / story value (device preference, #162, #258). */
  private layerSelect(): HTMLSelectElement {
    const sel = h('select', 'bb-field bb-layer');
    sel.setAttribute('aria-label', 'Vrstva na časové ose – hustota děje, přítomnost postavy, odchylka tempa nebo průběh hodnoty příběhu');
    sel.title = 'Vrstva pod akty: kde je děj hustý, kde je postava, kde se scénář liší od plánu, jak se mění hodnota příběhu';
    const kind = getSetting('timelineLayer');
    const chars = characters(this.ctx.scenes);
    const cur = kind === 'character' ? this.layerCharacter(chars) : '';
    sel.append(new Option('Vrstva: žádná', 'none', false, kind === 'none'), new Option('Vrstva: hustota děje', 'density', false, kind === 'density'), new Option('Vrstva: odchylka tempa', 'pace', false, kind === 'pace'), new Option('Vrstva: hodnota příběhu', 'value', false, kind === 'value'));
    if (chars.length) {
      const g = document.createElement('optgroup');
      g.label = 'Vrstva: přítomnost postavy';
      for (const c of chars) g.append(new Option(`Vrstva: přítomnost postavy ${c}`, `character:${c}`, false, kind === 'character' && c === cur));
      sel.append(g);
    } else if (kind === 'character') {
      // The layer stays on for when dialogue appears; shown so that "none" can switch it off.
      sel.append(new Option('Vrstva: přítomnost postavy (nikdo nemluví)', 'character:', false, true));
    }
    sel.addEventListener('change', () => {
      const v = sel.value;
      const kind: LayerKind = v.startsWith('character:') ? 'character' : (v as LayerKind);
      if (kind === 'character') this.layerChar = v.slice('character:'.length);
      // A new kind re-renders through onSetting; another character of the same kind does not.
      if (getSetting('timelineLayer') === kind) this.renderMain();
      else setSetting('timelineLayer', kind);
    });
    return sel;
  }

  /** The character of the layer: the chosen one while they are in the script, else the one in most scenes. */
  private layerCharacter(chars: readonly string[]): string {
    if (!chars.includes(this.layerChar)) this.layerChar = chars[0] ?? '';
    return this.layerChar;
  }

  /** The layer row under the acts, or null when none is on. Windows follow the ruler's steps. */
  private heatRow(step: number): HTMLElement | null {
    const kind = getSetting('timelineLayer');
    this.heatCache = null;
    if (kind === 'none') return null;
    if (kind === 'value') return this.valueRow(step);
    let cells: HeatCell[];
    let what: string;
    if (kind === 'density') {
      cells = densityLayer(this.data, step);
      what = 'Hustota děje';
    } else if (kind === 'pace') {
      cells = paceLayer(this.data, step, this.times());
      what = 'Odchylka tempa';
    } else {
      const name = this.layerCharacter(characters(this.ctx.scenes));
      if (!name) {
        cells = [];
        what = 'Přítomnost postavy';
      } else {
        cells = characterLayer(this.data, step, this.spansCache, name);
        what = `Přítomnost postavy ${name}`;
      }
    }
    this.heatCache = { what, cells };
    const legend = kind === 'density' ? 'výš = víc dění' : kind === 'pace' ? 'výš = víc mimo plán' : 'výš = víc ve scéně';
    const head = h('span', 'tl-head-label', 'Vrstva');
    head.append(h('span', 'tl-heat-what', what), h('span', 'tl-heat-legend', legend));
    head.title = `${what}: ${legend}. ${kind === 'density' ? 'Počítají se kartičky, dějové zlomy dvakrát a konce vazeb v úseku.' : kind === 'pace' ? 'Kartičky, jejichž délka nebo místo se liší od scénáře (Tempo).' : 'Podíl úseku, kdy postava mluví ve scéně.'}${kind === 'density' ? '' : ' Scény jsou na ose přepočtené na délku plánu.'} Hodnotu pod playheadem ukáže řádek Playhead.`;
    const row = this.row('tl-heat', head);
    const track = row.querySelector<HTMLElement>('.tl-track')!;
    track.setAttribute('role', 'img');
    track.setAttribute('aria-label', kind === 'character' && !cells.length ? 'Postava: ve scénáři zatím nikdo nemluví.' : summary(cells, what));
    const z = this.zoom();
    for (const c of cells) {
      const cell = h('div', 'tl-heat-cell');
      cell.style.left = `${c.start * z}px`;
      cell.style.width = `${Math.max(1, (c.end - c.start) * z - 1)}px`;
      cell.title = `${fmtMin(c.start)}–${fmtMin(c.end)} min: ${c.text}`;
      if (c.strength > 0) {
        const bar = h('span', 'tl-heat-bar');
        // Strength = height and depth of one colour (never colour alone).
        bar.style.height = `${Math.round(4 + c.strength * 18)}px`;
        bar.style.opacity = String(Math.round((0.5 + 0.45 * c.strength) * 100) / 100);
        cell.append(bar);
      }
      track.append(cell);
    }
    return row;
  }

  /**
   * The story value layer (#258, D-143): a mark at the start of each card with a value (▲ +, ▼ −, ◆ ±) at
   * the height of the running sum (+1, −1, ± 0), and the sum as a step line. Shape and sign, never colour alone.
   */
  private valueRow(step: number): HTMLElement {
    const arc = valueArc(this.data);
    const what = 'Hodnota příběhu';
    this.heatCache = { what, cells: valueCells(this.data, step, arc) };
    const legend = '▲ + ▼ − ◆ ±, čára = součet';
    const head = h('span', 'tl-head-label', 'Vrstva');
    head.append(h('span', 'tl-heat-what', what), h('span', 'tl-heat-legend', legend));
    head.title = `${what}: značka na začátku každé kartičky s hodnotou (▲ kladná, ▼ záporná, ◆ smíšená), výška a čára = průběžný součet (+ přidá 1, − ubere 1, ± nic). Hodnotu dáte v inspektoru kartičky nebo klávesou H. Součet pod playheadem ukáže řádek Playhead.`;
    const row = this.row('tl-heat tl-value', head);
    const track = row.querySelector<HTMLElement>('.tl-track')!;
    track.setAttribute('role', 'img');
    track.setAttribute('aria-label', valueSummary(arc));
    const z = this.zoom();
    const H = 44;
    const top = Math.max(1, ...arc.map((p) => p.sum));
    const bottom = Math.min(-1, ...arc.map((p) => p.sum));
    const y = (sum: number) => Math.round((6 + ((top - sum) / (top - bottom)) * (H - 12)) * 10) / 10;
    const w = Math.max(1, totalLength(this.data) * z);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'tl-value-svg');
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(H));
    svg.setAttribute('aria-hidden', 'true');
    const zero = document.createElementNS(NS, 'line');
    zero.setAttribute('class', 'tl-value-zero');
    for (const [k, v] of [['x1', 0], ['x2', w], ['y1', y(0)], ['y2', y(0)]] as const) zero.setAttribute(k, String(v));
    let d = `M0 ${y(0)}`;
    for (const p of arc) d += ` H${Math.round(p.t * z * 10) / 10} V${y(p.sum)}`;
    d += ` H${w}`;
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('class', 'tl-value-line');
    path.setAttribute('d', d);
    svg.append(zero, path);
    track.append(svg);
    for (const p of arc) {
      const m = h('span', 'tl-value-mark', p.v === '+' ? '▲' : p.v === '-' ? '▼' : '◆');
      m.dataset.v = p.v;
      m.dataset.beat = p.id;
      m.style.left = `${p.t * z}px`;
      m.style.top = `${y(p.sum)}px`;
      m.title = `${fmtMin(p.t)} min · ${p.title}: ${valueLabel(p.v)} · průběh ${signed(p.sum)}`;
      track.append(m);
    }
    return row;
  }

  /** Timeline row: sticky head + track. */
  private row(cls: string, head: HTMLElement): HTMLElement {
    const r = h('div', `tl-row ${cls}`);
    const hd = h('div', 'tl-head');
    hd.append(head);
    const track = h('div', 'tl-track');
    r.append(hd, track);
    return r;
  }

  private beatEl(b: Beat, z: number): HTMLElement {
    const c = this.colorOf(b);
    const el = h('div', 'tl-beat' + (this.sel?.kind === 'beat' && this.sel.id === b.id ? ' selected' : ''));
    el.dataset.beat = b.id;
    el.style.left = `${b.start * z}px`;
    el.style.width = `${Math.max(14, b.length * z)}px`;
    el.style.background = c;
    el.style.color = inkFor(c);
    const type = cardTypeOf(this.data, b.id);
    el.dataset.type = type;
    const title = h('span', 'tl-beat-title', b.title || 'Beat');
    // Narrow beats keep the room for the title; the edge still shows the type.
    if (b.length * z >= 56) title.prepend(typeIcon(type));
    el.append(title);
    const meta: string[] = [];
    const scLabel = sceneLabelOf(this.data, b, this.sceneLabels());
    if (scLabel) meta.push(scLabel);
    if (b.comments.length) meta.push(`💬 ${b.comments.length}`);
    if (b.image) meta.push('🖼');
    // The tags share the meta's line (the card is one title and one line high).
    const tags = this.tagMarks(b);
    if (meta.length || tags) {
      const m = h('span', 'tl-beat-meta', meta.join('  '));
      if (tags) m.append(tags);
      el.append(m);
    }
    const pace = this.paceMark(b);
    // A narrow beat has no room for the mark: a notch in its corner instead (a shape; the words are in
    // the tooltip and the inspector).
    if (pace && b.length * z >= 72) {
      el.append(pace);
      el.classList.add('has-pace');
    } else if (pace) el.classList.add('pace-notch');
    const dim = this.dimNote(b);
    const said = [tagsText(this.data, b, this.entities()), this.workText(b)].filter(Boolean).join(', ');
    el.title = `${b.title || 'Beat'} · ${fmtMin(b.start)}–${fmtMin(b.start + b.length)} min${said ? `\n${said}` : ''}${pace ? `\n${pace.title}` : ''}${dim ? `\n${dim}` : ''}${b.text ? `\n${this.readText(b.text)}` : ''}\n${this.keysHint()}`;
    this.markDim(el, dim);
    if (!this.readOnly) el.append(h('span', 'tl-h tl-h-l'), h('span', 'tl-h tl-h-r'));
    this.cardA11y(el, b);
    return el;
  }

  private timeAt(clientX: number): number {
    const sc = this.scroll!;
    const r = sc.getBoundingClientRect();
    return (clientX - r.left + sc.scrollLeft - HEAD_W) / this.zoom();
  }

  private laneAt(x: number, y: number): string | null {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    return el?.closest<HTMLElement>('.tl-lane')?.dataset.lane ?? null;
  }

  private onTimelineDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const t = e.target as HTMLElement;
    // The ruler moves the playhead – the chronology has neither (#167).
    if (t.closest('.tl-ruler .tl-track')) return this.byStory ? undefined : this.onRulerDown(e);
    // The playhead readout's buttons (a re-render here would swallow their click).
    if (t.closest('.tl-ph-read')) return;
    const laneHead = t.closest<HTMLElement>('[data-lane-head]');
    if (laneHead) {
      this.select({ kind: 'lane', id: laneHead.dataset.laneHead! });
      return;
    }
    const edge = t.closest<HTMLElement>('.tl-act-edge');
    const act = t.closest<HTMLElement>('.tl-act');
    const beatEl = t.closest<HTMLElement>('.tl-beat');
    if (!edge && !act && !beatEl) {
      if (t.closest('.tl-track') && !t.closest('.tl-scene')) {
        // A double click / tap is counted here: the first press redraws the timeline, so the browser
        // never fires `dblclick` on the row (#195).
        if (this.isDoublePress(e, 'track')) return this.onTimelineDblClick(e);
        this.select(null);
      }
      return;
    }
    const sl = this.scroll?.scrollLeft ?? 0;
    if (edge && !this.readOnly) {
      e.preventDefault();
      const i = Number(edge.dataset.act);
      this.drag = { kind: 'act', index: i, sx: e.clientX, sl, length: this.data.acts[i].length, moved: false };
    } else if (act) {
      this.select({ kind: 'act', id: this.data.acts[Number(act.dataset.act)].id });
      return;
    } else if (beatEl) {
      const b = this.beat(beatEl.dataset.beat!);
      if (!b) return;
      // No scrolling here: the drag below measures the scroll offset from `sl` (it would move the card).
      if (this.sel?.kind !== 'beat' || this.sel.id !== b.id) this.select({ kind: 'beat', id: b.id }, false);
      // The press keeps the browser's focus where it was (preventDefault below): the board takes it, so
      // its keys (arrows, Delete) work on the card just picked with the mouse.
      this.host.focus({ preventScroll: true });
      if (this.readOnly) return;
      e.preventDefault();
      if (this.byStory) {
        const from = chronoOrder(this.data).findIndex((x) => x.id === b.id);
        this.drag = { kind: 'chrono', id: b.id, sx: e.clientX, sl, from, moved: false };
      } else if (t.classList.contains('tl-h-r')) this.drag = { kind: 'resize-r', id: b.id, sx: e.clientX, sl, start: b.start, length: b.length, moved: false };
      else if (t.classList.contains('tl-h-l')) this.drag = { kind: 'resize-l', id: b.id, sx: e.clientX, sl, start: b.start, length: b.length, moved: false };
      // The line bands of the canvas before the drag: a card placed there by hand follows a new line (D-102 (a)).
      else this.drag = { kind: 'move', id: b.id, sx: e.clientX, sy: e.clientY, sl, start: b.start, lane: b.laneId, moved: false, bands: this.canvasLock ? undefined : autoLayout(this.data).lanes };
    }
    let last: PointerEvent | null = null;
    const move = (ev: PointerEvent) => {
      last = ev;
      this.onDragMove(ev);
    };
    // Auto-scroll when the pointer is near the left / right edge of the timeline.
    const timer = window.setInterval(() => {
      const sc = this.scroll;
      if (!last || !sc || !this.drag?.moved) return;
      const r = sc.getBoundingClientRect();
      const left = r.left + HEAD_W + 40;
      const right = r.right - 40;
      const v = last.clientX < left ? -Math.ceil((left - last.clientX) / 3) : last.clientX > right ? Math.ceil((last.clientX - right) / 3) : 0;
      if (!v) return;
      const before = sc.scrollLeft;
      sc.scrollLeft += Math.max(-24, Math.min(24, v));
      if (sc.scrollLeft !== before) this.onDragMove(last);
    }, 30);
    const up = () => {
      clearInterval(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const d = this.drag;
      this.drag = null;
      this.dragLaneH.clear();
      document.body.classList.remove('is-sorting');
      if (d?.kind === 'chrono' && d.moved && (this.canvasLock || this.readOnly)) {
        // Locked during the drag: what it wrote (its own undo step) is taken back, nothing goes out (D-119).
        if (d.wrote) {
          this.history.commit(boardEntries(this.data));
          this.history.undo(this.data);
        }
        this.lockedAttempt();
        this.render();
      } else if (d?.moved) {
        // The lock may come during the drag too (D-090): the canvas is not written then.
        if (d.kind === 'move' && d.bands && !this.canvasLock && !this.readOnly) followLanes(this.data, d.bands, new Map([[d.id, d.lane]]));
        this.changed();
      }
      if (this.pendingExternal) this.refreshExternal();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  private onDragMove(e: PointerEvent) {
    const d = this.drag;
    if (!d) return;
    const z = this.zoom();
    const dx = (e.clientX - d.sx + ((this.scroll?.scrollLeft ?? 0) - d.sl)) / z;
    const step = e.altKey ? 0.1 : SNAP;
    if (!d.moved) {
      if (Math.abs(e.clientX - d.sx) < 4 && (d.kind !== 'move' || Math.abs(e.clientY - d.sy) < 4)) return;
      // The chronology is never written while the canvas is locked (its first move writes every card).
      if (d.kind === 'chrono' && this.canvasLock) {
        this.drag = null;
        this.lockedAttempt();
        return;
      }
      d.moved = true;
      this.record();
      document.body.classList.add('is-sorting');
    }
    if (d.kind === 'chrono') {
      // The lock may come during the drag (the marks of other windows are read late): no more moves then.
      if (this.canvasLock || this.readOnly) return;
      // One place per SLOT the pointer went; the card's time in the script stays.
      const order = chronoOrder(this.data);
      const cur = order.findIndex((x) => x.id === d.id);
      const to = clamp(d.from + Math.round((e.clientX - d.sx + ((this.scroll?.scrollLeft ?? 0) - d.sl)) / SLOT), 0, order.length - 1);
      if (cur >= 0 && to !== cur && moveInChrono(this.data, d.id, to).length) d.wrote = true;
      this.renderTimeline();
      return;
    }
    const total = totalLength(this.data);
    if (d.kind === 'act') {
      resizeAct(this.data, d.index, snap(d.length + dx, step));
      this.renderTimeline();
      return;
    }
    const b = this.beat(d.id);
    if (!b) return;
    if (d.kind === 'move') {
      b.start = clamp(snap(d.start + dx, step), 0, Math.max(0, total - 0.5));
      const lane = this.laneAt(e.clientX, e.clientY);
      if (lane) b.laneId = lane;
    } else if (d.kind === 'resize-r') {
      b.length = Math.max(0.5, snap(d.length + dx, step));
    } else {
      const start = clamp(snap(d.start + dx, step), 0, d.start + d.length - 0.5);
      b.length = d.start + d.length - start;
      b.start = start;
    }
    this.renderTimeline();
  }

  private onTimelineDblClick(e: MouseEvent) {
    // The chronology has no time axis: a new card goes in through „+ Beat“.
    if (this.readOnly || this.byStory) return;
    const t = e.target as HTMLElement;
    if (t.closest('.tl-beat, .tl-scene, .tl-head, button')) return;
    const row = t.closest<HTMLElement>('.tl-lane');
    if (!row) return;
    this.record();
    const total = totalLength(this.data);
    const b = newBeat(this.data, row.dataset.lane!, clamp(snap(this.timeAt(e.clientX) - 1), 0, Math.max(0, total - 1)));
    this.sel = { kind: 'beat', id: b.id };
    this.changed();
    this.focusInspector();
  }

  // ------------------------------------------------------------------ acts view

  private renderActs() {
    if (this.byStory) {
      this.renderChronoActs();
      this.applyRoving();
      return;
    }
    this.paceCache = null; // also while dragging (no renderMain then)
    const ro = this.readOnly;
    const keep = [...this.actsHost.querySelectorAll<HTMLElement>('.ab-list')].map((l) => l.scrollTop);
    const keepX = this.actsHost.querySelector<HTMLElement>('.ab-cols')?.scrollLeft ?? 0;
    const cols = h('div', 'ab-cols');
    const groups = beatsByAct(this.data, (b) => this.laneVisible(b));
    const paces = this.ctx.scenes.length ? actPaces(this.data, this.ctx.scenes, this.times(), this.paceIdx()) : [];
    for (const g of groups) {
      const col = h('section', 'ab-col');
      col.style.setProperty('--c', g.act.color);
      const head = h('button', 'ab-col-head' + (this.sel?.kind === 'act' && this.sel.id === g.act.id ? ' selected' : ''));
      head.type = 'button';
      // A season's episode (#361): its cards only – the minutes of a column mean nothing there.
      const span = this.season?.word() ? '' : `${fmtMin(g.start)}–${fmtMin(g.end)} min · `;
      head.append(h('strong', '', g.act.name || `${this.season?.word() ?? 'Akt'} ${g.index + 1}`), h('span', 'muted small', `${span}${g.beats.length} ${g.beats.length === 1 ? 'beat' : g.beats.length >= 2 && g.beats.length <= 4 ? 'beaty' : 'beatů'}`));
      // The act's assignment and status (#348, D-174) as on the cards (#525); the chips are hidden from
      // screen readers, the button's name says them.
      const work = this.markChipsOf(actKey(g.act.id));
      if (work) head.append(work, h('span', 'bb-sr', `, ${this.markWordsOf(actKey(g.act.id))}`));
      const epNote = this.season?.colNote(g.act.id);
      if (epNote) head.append(h('span', 'small ab-ep', epNote));
      const ap = paces[g.index];
      if (ap) head.append(this.actPaceEl(ap.real, ap.over, 'ab-act-real'));
      head.addEventListener('click', () => this.select({ kind: 'act', id: g.act.id }));
      const list = h('div', 'ab-list');
      this.cardList(list, g.act.name || `Akt ${g.index + 1}`, 'vertical');
      list.dataset.act = String(g.index);
      list.dataset.empty = ro ? 'Žádné beaty.' : 'Přetáhněte sem beat nebo přidejte nový.';
      // Sequences (D-142): a heading before their cards (not an item of the list – its cards say it too).
      for (const sg of groupBySequence(this.data, g.index, g.beats)) {
        if (sg.id !== null) {
          const sh = h('div', 'ab-seq' + (this.sel?.kind === 'seq' && this.sel.id === sg.id ? ' selected' : ''), sg.name ?? '');
          sh.setAttribute('aria-hidden', 'true');
          const sid = sg.id;
          // The sequence's assignment and status (#348, D-174) as on the cards (#525).
          const work = this.markChipsOf(seqKey(sid));
          if (work) sh.append(work);
          const words = this.markWordsOf(seqKey(sid));
          sh.title = `Sekvence${words ? ` (${words})` : ''} – kliknutím upravíte`;
          sh.addEventListener('click', () => this.select({ kind: 'seq', id: sid }));
          list.append(sh);
        }
        for (const b of sg.beats) list.append(this.cardEl(b));
      }
      col.append(head, list);
      if (!ro) {
        const add = btn('btn small-btn ab-add', '+ Beat', `Přidat beat do: ${g.act.name}`);
        // One per act: the name starts with the visible text and says which act (WCAG 2.5.3, #130).
        add.setAttribute('aria-label', `+ Beat – ${g.act.name || 'akt'}`);
        add.addEventListener('click', () => {
          this.record();
          const last = g.beats[g.beats.length - 1];
          const start = last ? Math.min(last.start + 1, g.end - 0.5) : g.start + 0.5;
          const lane = this.laneFilter || (this.sel?.kind === 'lane' ? this.sel.id : '') || this.data.lanes[0].id;
          const b = newBeat(this.data, lane, start);
          this.sel = { kind: 'beat', id: b.id };
          this.changed();
          this.focusInspector();
        });
        col.append(add);
      }
      cols.append(col);
    }
    this.swapView(this.actsHost, [cols]);
    this.actsHost.querySelector('.ab-cols')!.scrollLeft = keepX;
    this.actsHost.querySelectorAll<HTMLElement>('.ab-list').forEach((l, i) => (l.scrollTop = keep[i] ?? 0));
    this.applyRoving();
  }

  private cardEl(b: Beat): HTMLElement {
    const c = this.colorOf(b);
    const lane = this.lane(b.laneId);
    const card = h('article', 'ab-card' + (this.sel?.kind === 'beat' && this.sel.id === b.id ? ' selected' : ''));
    card.dataset.id = b.id;
    card.style.setProperty('--c', c);
    if (b.image) {
      const img = h('img', 'ab-img');
      img.src = b.image;
      img.alt = '';
      img.draggable = false;
      card.append(img);
    }
    const type = cardTypeOf(this.data, b.id);
    card.dataset.type = type;
    const title = h('strong', 'ab-title', b.title || 'Beat');
    title.prepend(typeIcon(type));
    card.append(title);
    if (b.text) card.append(this.citedText('p', 'ab-text', b.text));
    const tags = this.tagMarks(b);
    if (tags) card.append(tags);
    const foot = h('div', 'ab-foot');
    const chip = h('span', 'ab-lane', lane?.name || 'Linka');
    chip.style.setProperty('--c', lane?.color ?? c);
    foot.append(chip, h('span', 'muted small', `${fmtMin(b.start)} min`));
    const scLabel = sceneLabelOf(this.data, b, this.sceneLabels());
    if (scLabel) foot.append(h('span', 'ab-scene', scLabel));
    if (b.comments.length) foot.append(h('span', 'muted small', `💬 ${b.comments.length}`));
    const link = this.season?.linkOf(b.id);
    if (link) {
      const ln = h('span', 'ab-link', '⇄');
      ln.title = link;
      foot.append(ln);
    }
    const pace = this.paceMark(b);
    if (pace) foot.append(pace);
    card.append(foot);
    const dim = this.dimNote(b);
    card.title = `${dim ? `${dim}\n` : ''}${this.keysHint()}`;
    this.markDim(card, dim);
    this.cardA11y(card, b);
    card.addEventListener('click', (e) => {
      // A double click opens the inspector: counted here, the first click redraws the card (#195).
      const double = this.isDoublePress(e, `card:${b.id}`);
      this.select({ kind: 'beat', id: b.id });
      // The drag's press keeps the focus where it was: the board takes it for its keys (as on the timeline).
      if (double) this.focusInspector();
      else this.host.focus({ preventScroll: true });
    });
    return card;
  }

  // ------------------------------------------------------------------ actions

  private addBeatQuick() {
    if (this.readOnly) return;
    this.record();
    const lane = this.laneForNew();
    let start: number;
    if (this.mode === 'timeline' && this.scroll) {
      start = snap(this.timeAt(this.scroll.getBoundingClientRect().left + HEAD_W + (this.scroll.clientWidth - HEAD_W) / 2));
    } else if (this.sel?.kind === 'act') {
      start = (actRanges(this.data).find((r) => r.act.id === this.sel!.id)?.start ?? 0) + 0.5;
    } else {
      const last = [...this.data.beats].sort((a, b) => b.start - a.start)[0];
      start = last ? last.start + 1 : 0.5;
    }
    const b = newBeat(this.data, lane, clamp(start, 0, Math.max(0, totalLength(this.data) - 1)));
    this.sel = { kind: 'beat', id: b.id };
    this.changed();
    this.focusInspector();
  }

  /** A new card in a lane (its menu, #195): where „+ Beat“ would put it, in that lane. */
  private addBeatIn(laneId: string) {
    if (!this.lane(laneId)) return;
    this.sel = { kind: 'lane', id: laneId };
    this.addBeatQuick();
  }

  /** The structure templates menu below `anchor` („Struktura ▾“, the empty canvas – D-099). */
  private showTemplateMenu(anchor: HTMLElement, fallback?: HTMLElement) {
    const r = anchor.getBoundingClientRect();
    showContextMenu(r.left, r.bottom + 4, this.templateItems(fallback), { fallbackFocus: fallback, opener: anchor });
  }

  private templateItems(fallback?: HTMLElement): MenuItem[] {
    return STRUCTURE_TEMPLATES.map(
      (x): MenuItem => ({
        label: x.name,
        hint: plural(x.acts.length, 'akt', 'akty', 'aktů'),
        disabled: this.readOnly,
        // From the empty canvas the button is gone once a template is used: the focus goes to
        // the canvas then (never lost on the page, D-099).
        action: () => void this.useTemplate(x.id).then((used) => used && fallback?.isConnected && fallback.focus({ preventScroll: true })),
      }),
    );
  }

  /** True when the template was applied. */
  private async useTemplate(id: string): Promise<boolean> {
    const tpl = STRUCTURE_TEMPLATES.find((x) => x.id === id);
    if (!tpl || this.readOnly || this.season?.word()) return false;
    const msg = this.data.beats.length
      ? `Použít šablonu „${tpl.name}“?\n\nAkty se nahradí strukturou šablony a její beaty se přidají do linky „Struktura“. Vaše beaty zůstanou na svých místech.`
      : `Použít šablonu „${tpl.name}“? Akty se nahradí a beaty šablony se přidají do linky „Struktura“.`;
    // While the question is open (#575) the project may become read-only or be closed, and a collaborator may
    // change the acts and sequences the template replaces.
    const still = sameProjectStill();
    const answer = await askDelete({
      now: () => (still() ? [this.data.acts.map((a) => [a.id, a.name, a.length]), this.data.canvas.seq ?? {}] : null),
      text: () => msg,
      readOnly: () => this.readOnly,
    });
    if (!goesOn(answer, (t) => this.showNotice(t), OTHER_PROJECT)) return false;
    this.record();
    applyTemplate(this.data, tpl);
    this.setZoomPref(0); // the new structure fits the window
    this.sel = null;
    this.changed();
    return true;
  }

  private deleteSelectedBeat() {
    if (this.sel?.kind !== 'beat' || this.readOnly) return;
    void this.deleteBeatsAsk([...this.selectedBeats()]);
  }

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
    const mod = e.ctrlKey || e.metaKey;
    // Never with Alt / AltGr / Option (it types letters there, D-134).
    if (mod && !e.altKey && shortcutLetter(e) === 'z') {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && !e.altKey && shortcutLetter(e) === 'y') {
      e.preventDefault();
      e.stopPropagation();
      this.redo();
      return;
    }
    // Alt+Enter: a linked card on the other side – its episode / its season (#361, D-180).
    if (e.key === 'Enter' && e.altKey && !mod && !e.shiftKey && this.sel?.kind === 'beat' && this.season?.linkOf(this.sel.id)) {
      e.preventDefault();
      e.stopPropagation();
      this.season.openLink(this.sel.id);
      return;
    }
    // Ctrl+Enter: the card's menu (#294) – for keyboards without the menu key, where F10 needs Fn. On a card,
    // on the board / canvas with a card selected, or on a button of the inspector; never in a text field.
    if (e.key === 'Enter' && mod && !e.altKey && !e.shiftKey && this.mode !== 'treatment') {
      const card = t.closest<HTMLElement>('.tl-beat, .ab-card, .cv-card');
      const where = card || t === this.host || t === this.canvas.el || (this.inspector.contains(t) && !!t.closest('button'));
      if (where) {
        // Never Enter's own action instead (the canvas would open the inspector) – no card shown: nothing.
        e.preventDefault();
        e.stopPropagation();
        this.openCardMenuByKey(card);
        return;
      }
    }
    // Enter / Space on a card of the timeline / acts (a tab stop, #195): its inspector.
    if ((e.key === 'Enter' || e.key === ' ') && !mod && t.matches('.tl-beat, .ab-card')) {
      e.preventDefault();
      const id = t.dataset.beat ?? t.dataset.id;
      if (id && !(this.sel?.kind === 'beat' && this.sel.id === id)) this.select({ kind: 'beat', id });
      this.focusInspector();
      return;
    }
    // H / Shift+H on a button of the inspector's tags (after adding a character …, #293): the story value of the
    // cards it shows, in every view – the focus stays on that button (the role select keeps H for its letters).
    if (!mod && !e.altKey && shortcutLetter(e) === 'h' && this.inspector.contains(t) && t.closest('.bb-tags-sec button') && this.sel?.kind === 'beat') {
      e.preventDefault();
      const ids = [...this.selectedBeats()];
      if (ids.length && !this.readOnly) this.cycleValue(ids, e.shiftKey ? -1 : 1, t.closest<HTMLElement>('[data-tag-key]')?.dataset.tagKey);
      return;
    }
    // Canvas: its own keys (only while it has the focus); nothing of the timeline's keys below.
    if (this.mode === 'canvas') {
      // A key the canvas used goes no further (Ctrl+= / − must not also zoom the script, D-060).
      if (this.canvas.onKey(e)) {
        e.stopPropagation();
        return;
      }
      if (e.key === 'Escape' && this.sel) this.select(null);
      else if (e.key === 'Escape' && this.hl) this.setHighlight(null);
      return;
    }
    if (e.key === 'Escape' && this.sel) {
      this.select(null);
      // On a sequence's block (#292): the focus stays on its redrawn block.
      if (t.matches('.tl-seq') && t.dataset.seq) this.focusSeq(t.dataset.seq);
      return;
    }
    // Esc: the selection first, then the highlight (#165).
    if (e.key === 'Escape' && this.hl) {
      this.setHighlight(null);
      return;
    }
    // The cards of the timeline / acts (#195): the arrows go between them (one tab stop per view), Alt + the
    // arrows move the card. The keys act on the focused card, else on the selected one (picked by the mouse,
    // the board itself has the focus – never on a lane's head or another control).
    const arrow = /^Arrow(Left|Right|Up|Down)$/.test(e.key);
    const onCard = t.matches('.tl-beat, .ab-card');
    // Only where cards are shown (never the treatment's prose – G4: nothing acts on a card unseen there).
    const cur = onCard ? (t.dataset.beat ?? t.dataset.id ?? null) : t === this.host && this.sel?.kind === 'beat' && this.cardView() ? this.sel.id : null;
    // Alt+← → is the browser's Back / Forward (Windows, the web): never on a card, even when nothing moves.
    if (arrow && e.altKey && !mod && cur) e.preventDefault();
    if (cur && !mod && !e.altKey && (arrow || e.key === 'Home' || e.key === 'End')) {
      e.preventDefault(); // the lists never scroll by the arrows: the focus goes and they follow it
      const next = this.neighbour(cur, e.key, e.ctrlKey || e.metaKey);
      if (next) this.goToCard(next);
      return;
    }
    if ((e.key === 'Home' || e.key === 'End') && (e.ctrlKey || e.metaKey) && cur && !e.altKey) {
      e.preventDefault();
      const next = this.neighbour(cur, e.key, true);
      if (next) this.goToCard(next);
      return;
    }
    // Alt + an arrow on a focused card that isn't the selected one (focused not by Tab – a click elsewhere, the
    // window back): it goes to that card first, as the arrows alone do – never silently nothing (#512).
    if (arrow && e.altKey && !mod && cur && !this.readOnly && !(this.sel?.kind === 'beat' && this.sel.id === cur)) this.goToCard(cur);
    if (this.sel?.kind !== 'beat' || this.readOnly) return;
    const b = this.beat(this.sel.id);
    // A card hidden by the lane filter is never moved by keys unseen (#195).
    if (!b || !this.laneVisible(b)) return;
    // Delete: on the card / the board – never on a lane's head or another control (G4).
    if ((e.key === 'Delete' || e.key === 'Backspace') && cur && this.selectedBeats().has(cur)) {
      e.preventDefault();
      this.deleteSelectedBeat();
      return;
    }
    // H / Shift+H: the story value of the selected cards (#256) – on the card / the board, never elsewhere.
    if (!mod && !e.altKey && shortcutLetter(e) === 'h' && cur && this.selectedBeats().has(cur)) {
      e.preventDefault();
      this.quietly(() => this.cycleValue([...this.selectedBeats()], e.shiftKey ? -1 : 1));
      return;
    }
    if (!arrow || !e.altKey || mod) return;
    // A focused card other than the selected one (cannot happen by the keys – they select): nothing moves.
    if (cur !== b.id) return;
    this.quietly(() => this.moveByKey(b, e.key, e.shiftKey));
  }

  /**
   * The card the arrows / Home / End go to from `id` (#195): on the timeline ← → in its lane, ↑ ↓ the nearest
   * card of the next lane with cards; in the acts ↑ ↓ in its act, ← → the same place of the next act with
   * cards. Home / End = the first / last of the lane / act, with Ctrl of the whole view. Null = none.
   */
  private neighbour(id: string, key: string, whole: boolean): string | null {
    const view = this.cardView();
    if (!view) return null;
    const idOf = (c: HTMLElement) => c.dataset.beat ?? c.dataset.id ?? '';
    // The lists of the view in their order, each with its cards in theirs (as shown), empty ones left out.
    const lists = [...view.querySelectorAll<HTMLElement>(this.mode === 'timeline' ? '.tl-lane .tl-track' : '.ab-list')]
      .map((l) => [...l.querySelectorAll<HTMLElement>(this.mode === 'timeline' ? '.tl-beat' : '.ab-card')])
      .filter((l) => l.length);
    const li = lists.findIndex((l) => l.some((c) => idOf(c) === id));
    if (li < 0) return lists[0] ? idOf(lists[0][0]) : null;
    const list = lists[li];
    const i = list.findIndex((c) => idOf(c) === id);
    if (key === 'Home') return idOf(whole ? lists[0][0] : list[0]);
    const last = <T,>(l: T[]): T => l[l.length - 1];
    if (key === 'End') return idOf(last(whole ? last(lists) : list));
    const along = this.mode === 'timeline' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (along.includes(key)) return idOf(list[i + (key === along[0] ? -1 : 1)] ?? list[i]);
    const other = lists[li + (key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1)];
    if (!other) return null;
    if (this.mode !== 'timeline') return idOf(other[Math.min(i, other.length - 1)]);
    // The timeline: the card of the other lane nearest in time (in the story: in its place); the earlier on a tie.
    const x = (c: HTMLElement) => parseFloat(c.style.left) || 0;
    const at = x(list[i]);
    // Half a pixel counts as a tie (the places are scaled by the zoom, never exact).
    return idOf(other.reduce((best, c) => (Math.abs(x(c) - at) < Math.abs(x(best) - at) - 0.5 ? c : best)));
  }

  /**
   * The keyboard goes to a card (#195): selected as by the mouse (the playhead, the inspector, the canvas's
   * selection) – but the view is not drawn again (G4): only the marks of the selection and the tab stop
   * change, so the focus moves within the same list and screen readers say just the card.
   */
  private goToCard(id: string) {
    this.keyAt = performance.now();
    this.roving = id;
    if (!(this.sel?.kind === 'beat' && this.sel.id === id && this.multi.size <= 1)) this.selectInPlace(id);
    this.focusCard(id);
  }

  /** `select` of a card shown in the timeline / acts without drawing the view again (see goToCard). */
  private selectInPlace(id: string) {
    const view = this.cardView();
    const el = view?.querySelector<HTMLElement>(`.tl-beat[data-beat="${CSS.escape(id)}"], .ab-card[data-id="${CSS.escape(id)}"]`);
    const card = this.beat(id);
    // A lane / an act selected (their heads are marked), or the card not shown: the full way.
    if (!view || !el || !card || (this.sel && this.sel.kind !== 'beat')) return this.select({ kind: 'beat', id });
    const moved = !cardsAt(this.data, this.playhead).some((x) => x.id === id);
    if (moved) this.setPlayhead(card.start, false);
    this.sel = { kind: 'beat', id };
    this.multi = new Set([id]);
    this.renderInspector();
    for (const c of view.querySelectorAll<HTMLElement>('.tl-beat, .ab-card')) {
      const on = c === el;
      if (c.classList.contains('selected') !== on) c.classList.toggle('selected', on);
      if (c.getAttribute('aria-selected') !== String(on)) c.setAttribute('aria-selected', String(on));
      c.tabIndex = on ? 0 : -1;
    }
    if (moved) this.revealPlayhead();
  }

  /**
   * Alt + an arrow moves the selected card (#195). The timeline: Alt+← → in time (Shift: 5 min), in the
   * story's order its place there; Alt+↑ ↓ to the lane above / below. The acts: Alt+↑ ↓ a place up / down in
   * its act (in the story's order: in the story), Alt+← → to the same place of the act before / after.
   * The new place is said to screen readers.
   */
  /** Alt + an arrow that cannot move the card: why, on the screen (its notice is read by screen readers too – #512). */
  private cannotMove(why: string) {
    this.showNotice(why);
  }

  private moveByKey(b: Beat, key: string, shift: boolean) {
    const back = key === 'ArrowLeft' || key === 'ArrowUp';
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
    if (this.byStory && (this.mode === 'timeline' ? horizontal : !horizontal)) {
      // In the acts a lane filter may hide cards: a step goes past the next SHOWN card (never a move unseen).
      const shown = chronoOrder(this.data)
        .filter((x) => this.laneVisible(x))
        .map((x) => x.id);
      const i = shown.indexOf(b.id) + (back ? -1 : 1);
      if (i < 0 || i >= shown.length) return this.cannotMove(back ? 'Kartička je v ději už první.' : 'Kartička je v ději už poslední.');
      if (this.chronoEdit(() => dropInChrono(this.data, b.id, shown, i), 'chrono-step')) {
        this.phLive.textContent = this.chronoPlace(b.id);
        if (this.mode === 'timeline') this.revealPlayhead();
      }
      return;
    }
    if (this.mode === 'timeline') {
      if (horizontal) {
        const d = (shift ? 5 : SNAP) * (back ? -1 : 1);
        const to = clamp(b.start + d, 0, Math.max(0, totalLength(this.data) - 0.5));
        if (to === b.start) return this.cannotMove(back ? 'Kartička je už na začátku osy.' : 'Kartička je už na konci osy.');
        this.record('arrow');
        b.start = to;
        this.changed();
        this.phLive.textContent = `${b.title || 'Bez názvu'}: ${fmtMin(b.start)}–${fmtMin(b.start + b.length)} min`;
        return;
      }
      const i = this.data.lanes.findIndex((l) => l.id === b.laneId) + (back ? -1 : 1);
      if (i < 0 || i >= this.data.lanes.length) return this.cannotMove(back ? 'Výš už žádná linka není.' : 'Níž už žádná linka není.');
      this.setLane([b.id], this.data.lanes[i].id); // says „Linka: …“ itself
      return;
    }
    if (this.mode !== 'acts') return;
    // The acts in the story's order: one list – Alt+↑ ↓ move in the story, the act is the script's (#512).
    if (this.byStory) return this.cannotMove('V pořadí podle děje posouvá kartičku Alt+↑ ↓. Do jiného aktu ji posunete v pořadí podle scénáře.');
    const groups = beatsByAct(this.data, (x) => this.laneVisible(x));
    const ai = groups.findIndex((g) => g.beats.some((x) => x.id === b.id));
    if (ai < 0) return;
    const i = groups[ai].beats.findIndex((x) => x.id === b.id);
    const to = horizontal ? ai + (back ? -1 : 1) : ai;
    if (!groups[to]) return this.cannotMove(back ? 'Před tímto aktem už žádný akt není.' : 'Za tímto aktem už žádný akt není.');
    const others = groups[to].beats.filter((x) => x.id !== b.id);
    const index = horizontal ? Math.min(i, others.length) : i + (back ? -1 : 1);
    if (index < 0 || index > others.length) return this.cannotMove(back ? 'Kartička je v aktu už první.' : 'Kartička je v aktu už poslední.');
    this.record('arrow'); // a held key is one undo step, as on the timeline
    dropIntoAct(this.data, b.id, to, index, groups[to].beats);
    this.changed();
    const now = beatsByAct(this.data, (x) => this.laneVisible(x)).find((g) => g.beats.some((x) => x.id === b.id));
    if (now) this.phLive.textContent = `${b.title || 'Bez názvu'}: ${now.act.name || `Akt ${now.index + 1}`}, ${now.beats.findIndex((x) => x.id === b.id) + 1}. z ${now.beats.length}`;
  }

  // ------------------------------------------------------------------ inspector

  /** The handle of the bottom sheet (narrow window, D-068): drag, click to cycle, keys. Hidden when wide. */
  private buildSheet() {
    this.grip = h('div', 'bb-sheet-grip');
    this.grip.setAttribute('role', 'separator');
    this.grip.setAttribute('aria-orientation', 'horizontal');
    this.grip.setAttribute('aria-label', 'Výška panelu Vlastnosti');
    this.grip.setAttribute('aria-valuemin', '30');
    this.grip.setAttribute('aria-valuemax', '85');
    this.grip.tabIndex = 0;
    this.grip.append(h('span', 'bb-sheet-handle'));
    this.insBody = h('div', 'bb-sheet-body');
    this.inspector.append(this.grip, this.insBody);
    let drag: { id: number; y: number; h: number; moved: boolean; now: number } | null = null;
    const bodyH = () => this.inspector.parentElement?.clientHeight ?? 0;
    this.grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      drag = { id: e.pointerId, y: e.clientY, h: this.inspector.offsetHeight, moved: false, now: this.inspector.offsetHeight };
      this.inspector.classList.add('dragging');
      try {
        this.grip.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic event */
      }
    });
    this.grip.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = e.clientY - drag.y;
      if (Math.abs(dy) > 4) drag.moved = true;
      if (!drag.moved) return;
      // While dragging only the height follows (the canvas adapts once it settles).
      drag.now = Math.max(0, Math.min(bodyH(), drag.h - dy));
      this.inspector.style.height = `${drag.now}px`;
    });
    const end = (e: PointerEvent, cancel: boolean) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      // The height dragged to (not the rendered one, which may still be animating).
      const px = d.now;
      this.inspector.classList.remove('dragging');
      this.inspector.style.height = '';
      if (cancel) return this.applySheet();
      if (!d.moved) return this.setSheet(sheetAfterKey(this.sheet, 'Enter')!, true);
      const to = sheetAfterDrag(px, bodyH());
      if (to === 'close') this.select(null);
      else this.setSheet(to, true);
    };
    this.grip.addEventListener('pointerup', (e) => end(e, false));
    this.grip.addEventListener('pointercancel', (e) => end(e, true));
    this.grip.addEventListener('lostpointercapture', (e) => end(e, true));
    this.grip.addEventListener('keydown', (e) => {
      const to = sheetAfterKey(this.sheet, e.key);
      if (!to) return;
      e.preventDefault();
      // The handle's keys are its own (↑ / ↓ must never move a beat on the timeline).
      e.stopPropagation();
      this.setSheet(to, true);
    });
    this.narrow?.addEventListener?.('change', () => this.applySheet());
    // The board resized (window, the pane next to the script): the sheet's height in px changes.
    queueMicrotask(() => {
      if (typeof ResizeObserver !== 'undefined' && this.inspector.parentElement) new ResizeObserver(() => this.tellCanvas()).observe(this.inspector.parentElement);
    });
  }

  /** The sheet at a height; `byUser` (the handle) is remembered on this device – 85 % never (D-068). */
  private setSheet(to: SheetSnap, byUser = false) {
    this.sheet = to;
    if (byUser && to !== 'high') setSetting('inspectorSheetLast', to);
    this.applySheet();
  }

  private applySheet() {
    this.inspector.dataset.snap = this.sheet;
    this.host.dataset.sheet = this.sheet;
    this.grip.setAttribute('aria-valuenow', String(Math.round(SHEET_SNAPS[this.sheet] * 100)));
    this.grip.setAttribute('aria-valuetext', this.sheet === 'low' ? 'nízký' : this.sheet === 'mid' ? 'střední' : 'vysoký');
    this.tellCanvas();
  }

  /** How much of the board the sheet covers (0 when wide or closed): the canvas keeps its cards above it. */
  private tellCanvas() {
    if (this.inspector.classList.contains('dragging')) return; // told once it settles
    const open = this.host.classList.contains('has-inspector') && !!this.narrow?.matches;
    // The height it settles at (not one in the middle of the transition).
    const px = open ? Math.round(SHEET_SNAPS[this.sheet] * (this.inspector.parentElement?.clientHeight ?? 0)) : 0;
    this.host.style.setProperty('--bb-sheet-h', `${px}px`);
    const one = this.sel?.kind === 'beat' && this.selectedBeats().size <= 1 ? this.sel.id : null;
    this.canvas.setSheet(px, one, this.sheet === 'high');
  }

  /** Editing (double click, Enter, „Upravit v inspektoru“): the sheet at least middle; the title field focused – not on touch (D-068). */
  private focusInspector() {
    if (this.sheet === 'low') this.setSheet('mid');
    if (this.narrow?.matches && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) return;
    setTimeout(() => {
      const f = this.inspector.querySelector<HTMLInputElement>('input.bb-title-input');
      f?.focus();
      f?.select();
    }, 0);
  }

  /**
   * The inspector after a change from elsewhere (#572): drawn again, except the field with the focus – what is
   * written there stays, the rest around it (status, assignment, tags …) is as the project has it.
   */
  private refreshInspector() {
    const a = typingTarget();
    const live = this.insBody;
    // What has the focus (else the first row seen) stays at its height, also when something is added above it (#713):
    // the panel scrolls, or its body does (the sheet of a narrow window).
    const back = [holdScroll(this.inspector, '', '.bb-row'), holdScroll(live, '', '.bb-row')];
    if (!a || !this.inspector.contains(a)) {
      this.renderInspector();
      for (const put of back) put();
      return;
    }
    // Its item is gone: what is written there stays on the screen (#571) until the field is left (#620).
    if (!this.selected()) {
      this.left.mark();
      return;
    }
    if (!this.insBody.contains(a)) return;
    const field = keptPart(a);
    if (field) syncActive(this.inspector);
    this.insBody = h('div', live.className);
    try {
      this.renderInspector();
      const fresh = this.insBody;
      // A group the new drawing hasn't (its scene unlinked by a colleague): nothing of it is worth keeping.
      if (field) redrawAround(live, fresh, field) || (field.dataset.together && live.replaceChildren(...fresh.childNodes));
      else {
        // A button: drawn again too, the focus goes to the same one.
        const like = (r: Element) => [...r.querySelectorAll<HTMLElement>('button, a, input, [tabindex]')];
        const key = (x: HTMLElement) => `${x.dataset.tagKey ?? ''}|${x.dataset.tagKey ? '' : `${x.className}|${x.getAttribute('aria-label') ?? x.textContent}`}`;
        const old = like(live).filter((x) => key(x) === key(a as HTMLElement));
        const to = like(fresh).filter((x) => key(x) === key(a as HTMLElement))[old.indexOf(a as HTMLElement)];
        live.replaceChildren(...fresh.childNodes);
        if (to && !(to as HTMLButtonElement).disabled) to.focus({ preventScroll: true });
      }
      // (What had the focus is gone: the panel keeps it – #696.)
      if (!a.isConnected && (!document.activeElement || document.activeElement === document.body)) focusView(this.inspector, 'Vlastnosti');
    } finally {
      this.insBody = live;
    }
    for (const put of back) put();
  }

  private renderInspector() {
    this.paceCache = null;
    const item = this.selected();
    this.shownSel = item ? this.sel : null;
    const wasOpen = this.host.classList.contains('has-inspector');
    this.host.classList.toggle('has-inspector', !!item);
    // Opening: the height as set (D-068: low for a selection; editing raises it in focusInspector).
    if (item && !wasOpen) this.sheet = sheetOnOpen({ edit: false, setting: getSetting('inspectorSheet'), last: getSetting('inspectorSheetLast') });
    if (!item) {
      // Closed (also by a collaborator) while the handle was being dragged: nothing of it stays.
      this.inspector.classList.remove('dragging');
      this.inspector.style.height = '';
    }
    if (!!item !== wasOpen) queueMicrotask(() => this.applySheet());
    if (!item || !this.sel) {
      this.insBody.replaceChildren();
      return;
    }
    const close = btn('bb-ins-close', '×', 'Zavřít');
    close.addEventListener('click', () => this.select(null));
    if (this.sel.kind === 'beat' && this.selectedBeats().size > 1) this.multiInspector(close);
    else if (this.sel.kind === 'beat') this.beatInspector(item as Beat, close);
    else if (this.sel.kind === 'act') this.actInspector(item as StoryAct, close);
    else if (this.sel.kind === 'seq') this.seqInspector(this.sel.id, close);
    else this.laneInspector(item as StoryLane, close);
  }

  /** Card type buttons (Scéna / Poznámka / Dějový zlom) for one or several beats. */
  private typeRow(ids: string[]): HTMLElement {
    const row = h('div', 'bb-row');
    row.append(h('span', 'bb-label-text', 'Typ kartičky'));
    const group = h('div', 'bb-types');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Typ kartičky');
    CARD_TYPES.forEach((t, i) => {
      const b = btn('btn bb-type', '', `${CARD_TYPE_LABELS[t]} (klávesa ${i + 1} na plátně)`);
      b.append(typeIcon(t), h('span', '', CARD_TYPE_LABELS[t]));
      b.setAttribute('aria-label', CARD_TYPE_LABELS[t]); // the visible word (#130); the key in the tooltip
      b.setAttribute('aria-pressed', String(ids.every((id) => cardTypeOf(this.data, id) === t)));
      b.disabled = this.readOnly || !!this.canvasLock;
      if (this.canvasLock && !this.readOnly) b.title = this.lockedText(); // (read-only: no bar on the canvas)
      b.addEventListener('click', () => this.setTypes(ids, t));
      group.append(b);
    });
    row.append(group);
    return row;
  }

  /** Several cards selected on the canvas: type and delete for all of them. */
  private multiInspector(close: HTMLElement) {
    const ids = [...this.selectedBeats()];
    const n = ids.length;
    const parts: HTMLElement[] = [close, h('h3', '', cardsDone('Vybrán', n))];
    parts.push(this.typeRow(ids));
    // The lane of all of them at once (#195); mixed lanes = an empty first choice.
    const lanes = new Set(ids.map((id) => this.beat(id)?.laneId));
    const lane = h('select', 'bb-field');
    if (lanes.size !== 1) lane.append(new Option('různé linky', '', true, true));
    for (const l of this.data.lanes) lane.append(new Option(l.name || 'Linka', l.id, false, lanes.size === 1 && lanes.has(l.id)));
    lane.disabled = this.readOnly;
    lane.addEventListener('change', () => lane.value && this.setLane(ids, lane.value));
    parts.push(this.field('Linka', lane));
    parts.push(h('p', 'muted small', 'Text a další vlastnosti upravíte po výběru jedné kartičky. Shift / Ctrl + klik přidává nebo odebírá kartičky z výběru.'));
    if (!this.readOnly) {
      const actions = h('div', 'bb-actions bb-ins-foot');
      const del = btn('btn danger', `Smazat ${n} ${n <= 4 ? 'kartičky' : 'kartiček'}`);
      del.addEventListener('click', () => void this.deleteBeatsAsk(ids));
      actions.append(del);
      parts.push(actions);
    }
    this.insBody.replaceChildren(...parts);
  }

  private field(label: string, control: HTMLElement): HTMLElement {
    const l = h('label', 'bb-row');
    l.append(h('span', 'bb-label-text', label), control);
    return l;
  }

  /**
   * Text field bound to a property; one undo point per editing session. `now` = the property as the board has it
   * now (undefined: the item is gone) – entered after a collaborator's change, the field shows it (#572).
   */
  private textInput(value: string, onValue: (v: string) => void, now: () => string | undefined, area = false, cls = '', after?: () => void): HTMLInputElement | HTMLTextAreaElement {
    const f = area ? h('textarea', 'bb-field bb-area') : h('input', 'bb-field ' + cls);
    f.value = value;
    f.disabled = this.readOnly;
    let recorded = false;
    f.addEventListener('focus', () => (recorded = false));
    f.addEventListener('input', () => {
      if (!recorded) {
        this.record();
        recorded = true;
      }
      onValue(f.value);
      this.emit();
      this.renderMain();
    });
    followProject(f, now, after);
    return f;
  }

  /** A text field of `was`: left after a collaborator deleted the item, what is written there is not lost (#571). */
  private ofItem<T extends HTMLInputElement | HTMLTextAreaElement>(f: T, col: string, was: { id: string }, field: string): T {
    f.addEventListener('change', () => this.ev.lost?.(col, was, field, f.value));
    return fieldPlace(f, col, was.id, field);
  }

  private numInput(value: number, min: number, onValue: (v: number) => void, now: () => number | undefined, place?: [col: string, item: string, field: string]): HTMLInputElement {
    const f = h('input', 'bb-field');
    f.type = 'number';
    f.step = '0.5';
    f.min = String(min);
    const shown = (v: number) => String(Math.round(v * 100) / 100);
    f.value = shown(value);
    f.disabled = this.readOnly;
    f.addEventListener('change', () => {
      const v = parseFloat(f.value.replace(',', '.'));
      if (!Number.isFinite(v)) return;
      this.record();
      onValue(Math.max(min, v));
      this.changed();
    });
    if (place) fieldPlace(f, ...place);
    followProject(f, () => {
      const v = now();
      return v === undefined ? undefined : shown(v);
    });
    return f;
  }

  private swatches(current: string, colors: string[], onPick: (c: string) => void, inherit?: string): HTMLElement {
    const wrap = h('div', 'bb-swatches');
    const opts = inherit !== undefined ? ['', ...colors] : colors;
    for (const c of opts) {
      const s = btn('bb-swatch', '', c ? `Barva ${c}` : 'Barva linky');
      s.style.background = c || inherit || '#888';
      if (!c) s.classList.add('inherit');
      s.setAttribute('aria-pressed', String(c === current));
      s.disabled = this.readOnly;
      s.addEventListener('click', () => {
        this.record();
        onPick(c);
        this.changed();
      });
      wrap.append(s);
    }
    return wrap;
  }

  private beatInspector(b: Beat, close: HTMLElement) {
    const ro = this.readOnly;
    // Collaborators' changes replace the beat objects while the inspector may stay open (and
    // focused): every change is written to the CURRENT beat with this id, never to `b`.
    const beatId = b.id;
    // (Deleted meanwhile: nothing here; the texts are kept as a conflict when the field is left – `ofItem`, #571.)
    const live = (f: (x: Beat) => void) => {
      const x = this.beat(beatId);
      if (x) f(x);
    };
    const parts: HTMLElement[] = [close, h('h3', '', CARD_TYPE_LABELS[cardTypeOf(this.data, b.id)])];
    parts.push(this.typeRow([beatId]));
    parts.push(this.field('Název', this.ofItem(this.textInput(b.title, (v) => live((x) => (x.title = stripInvisible(v))), () => this.beat(beatId)?.title, false, 'bb-title-input'), 'beats', b, 'title')));
    let citesOf: CiteField | undefined;
    const desc = this.textInput(b.text, (v) => live((x) => (x.text = stripInvisible(v))), () => this.beat(beatId)?.text, true, '', () => citesOf?.refresh());
    this.ofItem(desc, 'beats', b, 'text');
    parts.push(this.field('Popis', desc));
    const cites = this.ev.cites?.();
    if (cites) {
      // Citations of research sources (#286, D-194): the key and button insert one, the labels below edit it.
      const cf = (citesOf = citeField(desc, cites));
      if (!ro) {
        const add = btn('btn small tcite-add', 'Citace', `Vložit citaci zdroje z Rešerše (${TEXT_CITE_KEY})`);
        add.addEventListener('click', () => {
          desc.focus();
          cf.insert();
        });
        const bar = h('div', 'tcite-bar');
        bar.append(add);
        parts.push(bar, cf.row);
        keepWith(desc, bar, cf.row);
      } else parts.push(cf.row);
    }

    const lane = h('select', 'bb-field');
    for (const l of this.data.lanes) lane.append(new Option(l.name || 'Linka', l.id, false, l.id === b.laneId));
    lane.disabled = ro;
    lane.addEventListener('change', () => this.setLane([beatId], lane.value));
    followProject(fieldPlace(lane, 'beats', beatId, 'laneId'), () => this.beat(beatId)?.laneId);
    parts.push(this.field('Linka', lane));
    parts.push(this.tagsSection(beatId));
    const work = this.workSection(cardKey(beatId));
    if (work) parts.push(work);

    const time = h('div', 'bb-time');
    time.append(
      this.field('Začátek (min)', this.numInput(b.start, 0, (v) => live((x) => (x.start = Math.min(v, Math.max(0, totalLength(this.data) - 0.5)))), () => this.beat(beatId)?.start, ['beats', beatId, 'start'])),
      this.field('Délka (min)', this.numInput(b.length, 0.5, (v) => live((x) => (x.length = v)), () => this.beat(beatId)?.length, ['beats', beatId, 'length'])),
    );
    parts.push(time);
    const act = actRanges(this.data)[actIndexAt(this.data, b.start)];
    if (act) parts.push(h('p', 'muted small bb-inact', `${this.season?.word() ? 'V epizodě' : 'V aktu'}: ${act.act.name || this.season?.word() || 'Akt'}`));
    const seasonPart = this.season?.inspector(beatId);
    if (seasonPart) parts.push(seasonPart);
    parts.push(this.paceSection(b));
    parts.push(this.chronoSection(beatId));

    const colorRow = h('div', 'bb-row');
    colorRow.append(h('span', 'bb-label-text', 'Barva'), this.swatches(b.color, BEAT_COLORS, (c) => live((x) => (x.color = c)), this.lane(b.laneId)?.color ?? ''));
    parts.push(colorRow);

    // Scene link
    const sceneRow = h('div', 'bb-row');
    sceneRow.append(h('span', 'bb-label-text', 'Scéna ve scénáři'));
    const sel = h('select', 'bb-field');
    sel.append(new Option('— nepropojeno —', ''));
    for (const s of this.ctx.scenes) sel.append(new Option(`${s.label}. ${s.heading}`, s.id, false, s.id === b.sceneId));
    if (b.sceneId && !this.ctx.scenes.some((s) => s.id === b.sceneId)) sel.append(new Option('(scéna byla smazána)', b.sceneId, false, true));
    sel.disabled = ro;
    sel.addEventListener('change', () => {
      this.record();
      // „— nepropojeno —“ with further scenes: the first of them becomes the main one (D-112).
      live((x) => setMainScene(this.data, x, sel.value));
      this.changed();
    });
    followProject(fieldPlace(sel, 'beats', beatId, 'sceneId'), () => {
      const x = this.beat(beatId);
      return x && (x.sceneId ?? '');
    });
    sceneRow.append(sel);
    const sceneBtns = h('div', 'bb-actions');
    if (b.sceneId && this.ctx.scenes.some((s) => s.id === b.sceneId)) {
      const open = btn('btn small-btn', 'Otevřít scénu');
      open.addEventListener('click', () => this.ev.openScene(b.sceneId!));
      // The same scene in the other windows (Nástěnka, Natáčení – #193).
      const sceneId = b.sceneId;
      const show = menuButton(btn('btn small-btn', 'Ukázat v ▾', 'Ukázat scénu v jiném okně a položky Bible kartičky'));
      show.addEventListener('click', () => {
        const r = show.getBoundingClientRect();
        // The scene in the other windows, then the card's Bible entries (#193).
        const rel = relatedMenu({ kind: 'beat', id: beatId });
        const items = [...revealItems({ kind: 'scene', id: sceneId }, ['beats', 'editor']), ...(rel.length ? [{ separator: true, label: '' }, ...rel] : [])];
        showContextMenu(r.left, r.bottom + 4, items, { opener: show, label: 'Ukázat v' });
      });
      sceneBtns.append(open, show);
    } else if (!ro) {
      const create = btn('btn small-btn', 'Vytvořit scénu ve scénáři', 'Vloží do scénáře novou scénu se synopsí z beatu – na místo podle pořadí beatů');
      create.addEventListener('click', () => {
        const cur = this.beat(beatId);
        if (!cur) return;
        const id = this.ev.createScene(cur);
        if (!id) return;
        this.record();
        live((x) => (x.sceneId = id));
        this.changed();
        this.ev.openScene(id);
      });
      sceneBtns.append(create);
    }
    if (sceneBtns.childElementCount) sceneRow.append(sceneBtns);
    parts.push(sceneRow);
    const fix = this.lineFixRow(b);
    if (fix) parts.push(fix);
    parts.push(this.moreScenesRow(beatId));
    parts.push(this.charactersRow(b));
    parts.push(this.linksSection(beatId));
    parts.push(this.chainSection(beatId));

    // Image
    const imgRow = h('div', 'bb-row');
    imgRow.append(h('span', 'bb-label-text', 'Obrázek'));
    if (b.image) {
      const img = h('img', 'bb-ins-img');
      img.src = b.image;
      img.alt = '';
      imgRow.append(img);
    }
    if (!ro) {
      const acts = h('div', 'bb-actions');
      const pick = btn('btn small-btn', b.image ? 'Změnit obrázek' : '+ Obrázek');
      pick.addEventListener('click', async () => {
        const here = this.holds();
        try {
          const [src] = await pickImages(900, false);
          if (!src || !here()) return;
          if (!this.beat(beatId)) return this.showNotice('Kartičku mezitím někdo smazal – obrázek se nevložil.');
          this.record();
          live((x) => (x.image = src));
          this.changed();
        } catch (err) {
          void notify(`Obrázek se nepodařilo načíst.\n${err instanceof Error ? err.message : String(err)}`);
        }
      });
      acts.append(pick);
      if (b.image) {
        const rm = btn('btn small-btn', 'Odebrat');
        rm.addEventListener('click', () => {
          this.record();
          live((x) => delete x.image);
          this.changed();
        });
        acts.append(rm);
      }
      imgRow.append(acts);
    }
    parts.push(imgRow);

    parts.push(h('h4', '', `Diskuse${b.comments.length ? ` (${b.comments.length})` : ''}`));
    const thread = h('div');
    // The thread edits its own array; the change (added / removed comments) is carried over to the
    // current beat, which may be a newer object with collaborators' comments.
    const shown = b.comments;
    let known = new Set(shown.map((c) => c.id));
    renderThread(thread, {
      comments: shown,
      onChange: () => {
        const now = new Set(shown.map((c) => c.id));
        live((x) => {
          if (x.comments === shown) return;
          const removed = new Set([...known].filter((id) => !now.has(id)));
          const have = new Set(x.comments.map((c) => c.id));
          x.comments = [...x.comments.filter((c) => !removed.has(c.id)), ...shown.filter((c) => !known.has(c.id) && !have.has(c.id))];
        });
        // The card deleted meanwhile: a comment sent to it is not lost (#571).
        if (!this.beat(beatId)) for (const c of shown) if (!known.has(c.id)) this.ev.lost?.('beats', b, `comments[${c.id}]`, c.text);
        known = now;
        // Comments are not undoable (a discussion is never undone).
        this.history.absorb(boardEntries(this.data));
        this.ev.change();
        this.renderMain();
        this.renderInspector();
      },
      placeholder: 'Komentář pro tým…',
      draftKey: `beat:${beatId}`,
    });
    parts.push(thread);

    if (!ro) {
      const del = btn('btn danger', 'Smazat beat');
      del.addEventListener('click', () => this.deleteSelectedBeat());
      const actions = h('div', 'bb-actions bb-ins-foot');
      actions.append(del);
      parts.push(actions);
    }
    this.insBody.replaceChildren(...parts);
  }

  /** Scene id -> its label („12“, „12A“) in the script now. */
  private sceneLabels(): Map<string, string> {
    // Built once per list of scenes (every card asks while drawing – G4: not once per card).
    if (this.labels?.of !== this.ctx.scenes) this.labels = { of: this.ctx.scenes, map: new Map(this.ctx.scenes.map((s) => [s.id, s.label])) };
    return this.labels.map;
  }
  private labels: { of: readonly unknown[]; map: Map<string, string> } | null = null;

  /** Further scenes of a card (D-112): each with „Otevřít“ and „Odebrat“, more added by choosing. */
  private moreScenesRow(beatId: string): HTMLElement {
    const row = h('div', 'bb-row bb-more-scenes');
    const b = this.beat(beatId);
    if (!b) return row;
    const ro = this.readOnly;
    const locked = !!this.canvasLock;
    const byId = new Map(this.ctx.scenes.map((s) => [s.id, s]));
    const more = moreScenes(this.data, beatId);
    if (!b.sceneId && !more.length) return row; // the main scene first (the select above)
    row.append(h('span', 'bb-label-text', 'Další scény'));
    if (more.length) {
      const ul = h('ul', 'bb-scene-list');
      for (const id of more) {
        const s = byId.get(id);
        const li = h('li', 'bb-scene-item');
        li.append(h('span', 'bb-scene-name', s ? `${s.label}. ${s.heading}` : '(scéna byla smazána)'));
        const acts = h('div', 'bb-actions');
        if (s) {
          const open = btn('btn small-btn', 'Otevřít', `Otevřít scénu ${s.label}`);
          open.addEventListener('click', () => this.ev.openScene(id));
          acts.append(open);
        }
        if (!ro) {
          const rm = btn('btn small-btn', 'Odebrat', s ? `Odebrat scénu ${s.label} z kartičky` : 'Odebrat smazanou scénu z kartičky');
          rm.disabled = locked;
          rm.addEventListener('click', () => this.editLinks(() => removeMoreScene(this.data, beatId, id)));
          acts.append(rm);
        }
        li.append(acts);
        ul.append(li);
      }
      row.append(ul);
    }
    if (!ro) {
      const have = new Set(scenesOfBeat(this.data, b));
      // A choice and a button (as for links): arrow keys on a closed select fire `change` on Windows.
      const pick = h('div', 'bb-link-add');
      pick.dataset.together = pick.dataset.key = 'add-scene';
      const add = h('select', 'bb-field');
      add.setAttribute('aria-label', 'Další scéna ke kartičce');
      const fill = () => {
        const was = add.value;
        const now = this.beat(beatId);
        const taken = now ? new Set(scenesOfBeat(this.data, now)) : have;
        add.replaceChildren(new Option('— vyberte scénu —', ''));
        for (const s of this.ctx.scenes) if (!taken.has(s.id)) add.append(new Option(`${s.label}. ${s.heading}`, s.id));
        add.value = [...add.options].some((o) => o.value === was) ? was : '';
      };
      fill();
      add.addEventListener('focus', fill); // kept while all around it was drawn again: the scenes there are now
      const ok = btn('btn small-btn', '+ Další scéna');
      const full = more.length >= SCENE_LIST_MAX;
      add.disabled = ok.disabled = locked || full || add.options.length <= 1;
      if (locked) ok.title = this.lockedText();
      else if (full) ok.title = `Kartička může mít nejvýš ${SCENE_LIST_MAX} dalších scén.`;
      ok.addEventListener('click', () => {
        const id = add.value;
        if (!id) return add.focus();
        this.editLinks(() => addMoreScene(this.data, beatId, id));
        // Focus stays in the row: the choice, or (no scene left to add) the last scene's „Odebrat“.
        const row = this.inspector.querySelector<HTMLElement>('.bb-more-scenes');
        (row?.querySelector<HTMLElement>('select:not(:disabled)') ?? row?.querySelector<HTMLElement>('.bb-scene-item:last-child button:last-child') ?? null)?.focus();
      });
      pick.append(add, ok);
      row.append(pick);
    }
    return row;
  }

  /** „Pořadí v ději“ (#167): the card's place in the story's world, ↑ ↓ and an optional label. */
  private chronoSection(beatId: string): HTMLElement {
    const sec = h('div', 'bb-chrono-sec');
    sec.append(h('h4', 'bb-label-text', 'Pořadí v ději'));
    const order = chronoOrder(this.data);
    const i = order.findIndex((x) => x.id === beatId);
    const jump = chronoJumps(this.data).get(beatId);
    const pos = h('p', 'small bb-chrono-pos', `${this.chronoPlace(beatId)}${hasChrono(this.data) ? '' : ' (zatím jako ve scénáři)'}`);
    if (jump) pos.append(' · ', this.jumpMark(jump, 'bb-jump'), ` ${JUMP_TEXT[jump].text}`);
    sec.append(pos);
    const ro = this.readOnly;
    const locked = !!this.canvasLock;
    if (!ro) {
      const acts = h('div', 'bb-actions');
      const step = (dir: -1 | 1, cls: string) => {
        if (this.chronoEdit(() => stepInChrono(this.data, beatId, dir), 'chrono-step')) {
          this.phLive.textContent = this.chronoPlace(beatId);
          const b = this.inspector.querySelector<HTMLButtonElement>(`.${cls}`);
          (b && !b.disabled ? b : this.inspector.querySelector<HTMLButtonElement>('.bb-chrono-up:not(:disabled), .bb-chrono-down:not(:disabled)'))?.focus();
        }
      };
      const up = btn('btn small-btn bb-chrono-up', '\u2191\uFE0E Dřív', 'Stane se v příběhu o jedno místo dřív');
      up.disabled = i <= 0;
      up.addEventListener('click', () => step(-1, 'bb-chrono-up'));
      const down = btn('btn small-btn bb-chrono-down', '\u2193\uFE0E Později', 'Stane se v příběhu o jedno místo později');
      down.disabled = i < 0 || i >= order.length - 1;
      down.addEventListener('click', () => step(1, 'bb-chrono-down'));
      acts.append(up, down);
      sec.append(acts);
    }
    const inp = h('input', 'bb-field bb-chrono-label');
    inp.value = chronoLabel(this.data, beatId);
    limitChars(inp, CHRONO_LABEL_MAX);
    inp.placeholder = 'např. o 10 let dříve';
    inp.disabled = ro || locked;
    let recorded = false;
    inp.addEventListener('focus', () => (recorded = false));
    inp.addEventListener('input', () => {
      // Never while locked (the first label writes keys for every card) – the field is disabled then anyway.
      if (this.readOnly || this.canvasLock) return;
      if (!recorded) {
        this.record();
        recorded = true;
      }
      if (!setChronoLabel(this.data, beatId, inp.value).length) return;
      this.emit();
      this.renderMain();
    });
    followProject(inp, () => (this.beat(beatId) ? chronoLabel(this.data, beatId) : undefined));
    sec.append(this.field('Štítek v ději', inp));
    if (locked && !ro) sec.append(h('p', 'muted small', this.lockedText('Pořadí v ději')));
    return sec;
  }

  /** „Tempo“ of a card (#160): the plan against the script, in words. */
  private paceSection(b: Beat): HTMLElement {
    const sec = h('div', 'bb-pace-sec');
    sec.append(h('h4', 'bb-label-text bb-pace-h', 'Tempo'));
    const p: BeatPace | null = beatPace(this.data, b, this.times(), this.paceIdx());
    if (!p) {
      sec.append(h('p', 'muted small', scenesOfBeat(this.data, b).length ? 'Scéna kartičky byla ze scénáře smazána – tempo nelze porovnat.' : 'Bez scény – tempo nelze porovnat.'));
      return sec;
    }
    const dl = h('dl', 'bb-pace-list');
    const row = (k: string, v: string, off = false) => dl.append(h('dt', '', k), h('dd', off ? 'off' : '', v));
    row('Plán', `${fmtMin(p.planStart)}–${fmtMin(p.planStart + p.planLength)} min (${fmtMin(p.planLength)} min)`);
    row('Scénář', `${pagesOf(p.realStart, p.realEnd - p.realStart)} (${fmtMin(p.realLength)} min)`);
    row('Délka', `${signedMin(p.lengthDiff)} proti plánu`, p.lengthOff);
    row('Místo v příběhu', `plán ${Math.round(p.planPos * 100)} % · scénář ${Math.round(p.realPos * 100)} %`, p.posOff);
    const notes = [' Odhad: 1 strana = 1 min.'];
    if (p.covered < 1) notes.push(` Scénář zatím pokrývá ${Math.round(p.covered * 100)} % plánu (po poslední kartičku se scénou) – místo se porovnává s touto částí.`);
    if (scenesOfBeat(this.data, b).some((id) => (this.paceIdx().cards.get(id)?.length ?? 0) > 1)) notes.push(' Scénu sdílí víc kartiček – její délka se dělí podle jejich plánu.');
    sec.append(dl, h('p', 'muted small' + (paceOff(p) ? ' bb-pace-note' : ''), (paceOff(p) ? '± ' : '') + paceText(p) + notes.join('')));
    return sec;
  }

  /** „Pokrytí ▾“ (D-112): „Scéna“ cards without a scene, scenes without a card, creating the missing scenes. */
  private showCoverage(anchor: HTMLElement) {
    const r = anchor.getBoundingClientRect();
    showContextMenu(r.left, r.bottom + 4, this.coverageItems(), { opener: anchor, label: 'Pokrytí scénáře' });
  }

  private coverageItems(): MenuItem[] {
    const cov = coverage(this.data, this.ctx.scenes);
    const items: MenuItem[] = [];
    items.push({ label: `Kartičky typu Scéna bez scény (${cov.cards.length})`, disabled: !cov.cards.length, submenu: cov.cards.length ? cov.cards.map((b) => ({ label: b.title || 'Bez názvu', action: () => this.jumpToBeat(b.id) })) : undefined });
    items.push({ label: `Scény bez kartičky (${cov.scenes.length})`, disabled: !cov.scenes.length, submenu: cov.scenes.length ? cov.scenes.map((s) => ({ label: `${s.label}. ${s.heading}`, action: () => this.ev.openScene(s.id) })) : undefined });
    items.push({ separator: true, label: '' });
    // Not while the canvas is locked (D-090 (4)): the card types and scenes shown may be incomplete.
    items.push({ label: `Vytvořit chybějící scény (${cov.cards.length})`, disabled: this.readOnly || !!this.canvasLock || !cov.cards.length, hint: this.canvasLock ? 'zamčeno' : undefined, action: () => void this.createMissingScenes() });
    items.push({ label: `Vytvořit kartičky pro scény (${cov.scenes.length})`, disabled: this.readOnly || !!this.canvasLock || !cov.scenes.length, hint: this.canvasLock ? 'zamčeno' : undefined, action: () => void this.createMissingCards() });
    return items;
  }

  /**
   * One empty scene (synopsis = the card) for every „Scéna“ card without a scene, in story order, each at
   * its place by the order of the cards – after asking. The script's own undo takes them back.
   */
  private async createMissingScenes() {
    if (this.readOnly || this.asking) return;
    if (this.canvasLock) return this.lockedAttempt();
    const cards = coverage(this.data, this.ctx.scenes).cards;
    if (!cards.length) return;
    const here = this.holds();
    this.asking = true;
    try {
      const n = cards.length;
      const ok = await ask(`Vložit do scénáře ${n} ${n === 1 ? 'novou scénu' : n <= 4 ? 'nové scény' : 'nových scén'} se synopsí z kartiček?\n\nScény se vloží podle pořadí kartiček; vrátit je můžete pomocí Zpět v editoru.`, { ok: 'Vložit', cancel: 'Zrušit' });
      if (!ok || !here()) return;
    } finally {
      this.asking = false;
    }
    if (this.canvasLock) return this.lockedAttempt(); // locked while asking
    this.record();
    let made = 0;
    // In story order: each new scene goes after the scene of the card before it (sceneInsertIndex).
    for (const c of coverage(this.data, this.ctx.scenes).cards) {
      const cur = this.beat(c.id);
      if (!cur) continue;
      const id = this.ev.createScene(cur);
      if (!id) continue;
      cur.sceneId = id;
      made++;
    }
    this.changed();
    this.showNotice(made === 1 ? 'Do scénáře byla vložena 1 scéna.' : made >= 2 && made <= 4 ? `Do scénáře byly vloženy ${made} scény.` : made ? `Do scénáře bylo vloženo ${made} scén.` : 'Žádná scéna nebyla vložena.');
  }

  /**
   * One „Scéna“ card for every scene without a card (#157), in script order on the timeline, in the first (or the filtered)
   * lane, without a canvas position – after asking. One Beat Board undo step takes them all back; the
   * script is never changed.
   */
  private async createMissingCards() {
    if (this.readOnly || this.asking) return;
    if (this.canvasLock) return this.lockedAttempt();
    const n = coverage(this.data, this.ctx.scenes).scenes.length;
    if (!n) return;
    const here = this.holds();
    this.asking = true;
    try {
      const ok = await ask(`Vytvořit ${n} ${n === 1 ? 'kartičku' : n <= 4 ? 'kartičky' : 'kartiček'} pro scény, které zatím žádnou kartičku nemají?\n\nKartičky se seřadí na časové ose podle scénáře; vrátit je můžete pomocí Zpět v Beat Boardu.`, { ok: 'Vytvořit', cancel: 'Zrušit' });
      if (!ok || !here()) return;
    } finally {
      this.asking = false;
    }
    if (this.canvasLock) return this.lockedAttempt(); // locked while asking
    // The first lane – or the lane shown by the filter, so the new cards are not hidden.
    const lane = this.lane(this.laneFilter) ?? this.data.lanes[0];
    if (!lane) return;
    // Computed again: the script or the board may have changed while asking.
    const total = totalLength(this.data);
    const spans = scriptTimeline(this.ctx.blocks, this.ctx.scenes, this.ctx.pageSize, total);
    const cards = cardsForScenes(this.data, this.ctx.scenes, spans, total);
    if (!cards.length) return this.showNotice('Všechny scény už kartičku mají.');
    this.record();
    let first = '';
    for (const c of cards) {
      const beat = newBeat(this.data, lane.id, c.start, { title: c.title, text: c.text, length: c.length, sceneId: c.sceneId });
      first ||= beat.id;
    }
    this.sel = { kind: 'beat', id: first };
    this.multi = new Set([first]);
    this.changed();
    const made = cards.length;
    this.showNotice(made === 1 ? 'Vytvořena 1 kartička.' : made <= 4 ? `Vytvořeny ${made} kartičky.` : `Vytvořeno ${made} kartiček.`);
  }

  /** Selects a card from outside the Beat Board (the panel of scenes, D-112). */
  revealBeat(id: string) {
    this.jumpToBeat(id);
  }

  /**
   * Shows a scene asked for from another window (#193): the playhead goes to it even when it was
   * there before, and its first card (in story order) is selected – none when the scene has no card
   * (the inspector never shows an unrelated card).
   */
  showScene(sceneId: string) {
    const card = sortBeats(this.data, this.data.beats).find((b) => scenesOfBeat(this.data, b).includes(sceneId));
    if (card) this.jumpToBeat(card.id);
    else if (this.sel) this.select(null);
    // After the selection: a selected card moves the playhead to its own start.
    this.followed = '';
    this.followScene(sceneId);
  }

  /**
   * Shows a story line asked for from another window (#193, D-132): on the timeline (the canvas and the
   * acts have no lines), in sight, selected (its inspector) and its name focused.
   */
  showLine(id: string) {
    if (!this.lane(id)) return;
    if (this.laneFilter && this.laneFilter !== id) this.laneFilter = '';
    if (this.mode !== 'timeline') this.setMode('timeline');
    this.select({ kind: 'lane', id });
    const head = this.host.querySelector<HTMLElement>(`[data-lane-head="${CSS.escape(id)}"]`);
    if (head) showFound(head);
  }

  /** Selects a card (its view stays; the canvas brings it into view). */
  private jumpToBeat(id: string) {
    const b = this.beat(id);
    if (!b) return;
    if (this.laneFilter && b.laneId !== this.laneFilter) this.laneFilter = '';
    // A card hidden by the status filter is shown as well (#525) – never selected unseen.
    const offStatus = !this.statusShown(b);
    if (offStatus) this.statusFilter = '';
    this.select({ kind: 'beat', id });
    if (this.mode === 'canvas') this.canvas.reveal(id);
    // The select and the screen reader say it at once (the manual test of #525: the select kept the old status).
    if (offStatus) this.statusFilterOff();
  }

  /** A change of the causal links: like positions, not while the canvas is locked (D-090 (4), D-111). */
  private editLinks(fn: () => void) {
    if (this.readOnly) return;
    if (this.canvasLock) return this.lockedAttempt();
    this.record();
    fn();
    this.changed();
  }

  // ------------------------------------------------------------------ highlight (#165 / #166)

  /** Cards and links of the highlight, or null when nothing is highlighted. */
  private highlight(): HighlightSet | null {
    if (this.hlCache === undefined) this.hlCache = this.computeHighlight();
    return this.hlCache;
  }

  private computeHighlight(): HighlightSet | null {
    this.liveCharHl();
    const x = this.hl;
    if (!x) return null;
    const set = highlightSet(this.data, this.ctx.scenes, x, this.entities());
    // The chain's card is gone (also deleted by a colleague): the highlight ends – and is told.
    if (!set) {
      this.hl = null;
      this.phLive.textContent = 'Zvýraznění zrušeno – kartička řetězu byla smazána.';
    }
    return set;
  }

  private setHighlight(x: Highlight | null) {
    // The button pressed is rebuilt by the renders below: the focus goes back to its successor.
    const key = (document.activeElement as HTMLElement | null)?.dataset?.hlKey;
    this.hl = x;
    this.hlCache = undefined;
    this.renderMain();
    this.renderInspector();
    if (key) (this.inspector.querySelector<HTMLElement>(`[data-hl-key="${CSS.escape(key)}"]`) ?? this.hlBox.querySelector<HTMLElement>('select'))?.focus();
    this.phLive.textContent = this.hl ? this.highlightText() : 'Zvýraznění zrušeno.';
  }

  /** „postava JANA (5 z 12 kartiček)“ (+ „(další 2 skryté filtrem linek)“); `short` = for a narrow toolbar. */
  private highlightText(short = false): string {
    const set = this.highlight();
    const x = this.hl;
    if (!x || !set) return '';
    const { what, short: name } = this.hlWhat(x);
    // Counted from the cards the user sees: the lane filter hides some in Akty and Plátno (not on the timeline).
    const seen = (b: Beat) => this.laneVisible(b);
    const shown = this.data.beats.filter(seen);
    const lit = shown.filter((b) => set.ids.has(b.id)).length;
    const hidden = this.data.beats.filter((b) => !seen(b) && set.ids.has(b.id)).length;
    if (short) return `${name} (${lit}/${shown.length}${hidden ? ` +${hidden} ${pluralForm(hidden, 'skrytá', 'skryté', 'skrytých')}` : ''})`;
    const more = hidden ? ` (${pluralForm(hidden, 'další', 'další', 'dalších')} ${plural(hidden, 'skrytá', 'skryté', 'skrytých')} filtrem ${this.statusFilter ? (this.laneFilter ? 'linek a stavu' : 'stavu') : 'linek'})` : '';
    return `Zvýrazněno: ${what} (${lit} z ${shown.length} ${shown.length === 1 ? 'kartičky' : 'kartiček'})${more}`;
  }

  /** A highlight in words: `what` for the chip and screen readers, `short` for a narrow toolbar. */
  private hlWhat(x: Highlight): { what: string; short: string } {
    switch (x.kind) {
      case 'character': {
        const n = this.charName(x);
        return { what: `postava ${n}`, short: n };
      }
      case 'chain': {
        const n = this.beat(x.id)?.title || 'Bez názvu';
        return { what: `řetěz „${n}“`, short: `řetěz ${n}` };
      }
      case 'entity': {
        const e = this.entities().find((y) => y.id === x.id);
        const n = e?.name || 'Bez názvu';
        return { what: `${e?.kind === 'location' ? 'místo' : 'postava'} ${n} (štítek)`, short: n };
      }
      case 'value':
        return { what: `hodnota ${valueSign(x.v)} (${valueName(x.v).toLowerCase()})`, short: `hodnota ${valueSign(x.v)}` };
      case 'line': {
        const n = laneOf(this.data.lanes, x.id)?.name || 'Linka';
        return { what: `linka ${n} (i další linky)`, short: `linka ${n}` };
      }
      case 'person':
        return x.mine ? { what: `moje kartičky (${x.p.n})`, short: 'moje' } : { what: `kartičky přiřazené: ${x.p.n}`, short: x.p.n };
      case 'status': {
        const st = this.ev.workUi?.()?.work().statuses.find((y) => y.id === x.id);
        const n = st ? statusName(st) : 'smazaný stav';
        return { what: `stav ${n}`, short: n };
      }
    }
  }

  /** Why a card is dimmed (the tooltip, and what a screen reader hears), or '' when it is not. */
  private dimNote(b: Beat): string {
    const why = dimReason(this.data, this.ctx.scenes, this.hl, this.highlight(), b);
    const name = this.hl?.kind === 'character' ? this.charName(this.hl) : '';
    // A Bible character lights its tagged cards too (#296): a dimmed card has neither.
    const tag = this.hl?.kind === 'character' && this.hl.id ? ' a kartička nemá její štítek' : '';
    return why === 'not-speaking'
      ? `Mimo zvýraznění: ${name} v jejích scénách nemluví${tag}.`
      : why === 'no-scene'
        ? tag
          ? `Mimo zvýraznění: kartička nemá scénu ve scénáři ani štítek postavy ${name}.`
          : 'Mimo zvýraznění: kartička nemá scénu ve scénáři, její postavy nejsou známé.'
        : why === 'not-in-chain'
          ? 'Mimo zvýraznění: kartička není v řetězu.'
          : why === 'no-tag' && (this.hl?.kind === 'person' || this.hl?.kind === 'status')
            ? `Mimo zvýraznění: kartička ${this.hl.kind === 'person' ? 'není přiřazená' : 'nemá tento stav'} (${this.hlWhat(this.hl).what}).`
          : why === 'no-tag' && this.hl && this.hl.kind !== 'character' && this.hl.kind !== 'chain'
            ? `Mimo zvýraznění: kartička nemá ${this.hl.kind === 'line' ? 'tuto linku ani jako další' : 'tento štítek'} (${this.hlWhat(this.hl).what}).`
            : '';
  }

  private markDim(el: HTMLElement, note: string) {
    el.classList.toggle('dim', !!note);
    if (note) el.setAttribute('aria-description', 'mimo zvýraznění');
    else el.removeAttribute('aria-description');
  }

  /** The character select and the chip „Zvýrazněno: … ×“ in the toolbar (all three views). */
  private renderHighlight() {
    this.liveCharHl();
    const box = this.hlBox;
    const focused = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.hl : undefined;
    const x = this.hl;
    const sel = h('select', 'bb-field bb-char-filter');
    sel.dataset.hl = 'select';
    // Characters (#296): each once – who speaks in the scenes (as the script names them) and the Bible
    // characters on cards; a speaker who is a Bible character (its name or an alias) is that character.
    const tags = tagHighlightChoices(this.data, this.entities());
    const people: { key: string; label: string; hl: Highlight }[] = [];
    const person = (hl: Highlight & { kind: 'character' }) => {
      const key = this.charKey(hl);
      if (!people.some((p) => p.key === key)) people.push({ key, label: `Zvýraznit postavu: ${this.charName(hl)}`, hl });
    };
    for (const c of characters(this.ctx.scenes)) person(this.charHl(c));
    for (const e of tags.characters) person({ kind: 'character', name: '', id: e.id });
    // The tags of cards (#257): Bible places, story values and lines – each its own group.
    const tagOpts: { group: string; items: { key: string; label: string; hl: Highlight }[] }[] = [
      { group: 'Postavy', items: people },
      { group: 'Místa ze štítků', items: tags.places.map((e) => ({ key: `e:${e.id}`, label: `Zvýraznit místo: ${e.name || 'Bez názvu'}`, hl: { kind: 'entity', id: e.id } as Highlight })) },
      { group: 'Hodnota příběhu', items: tags.values.map((v) => ({ key: `v:${v}`, label: `Zvýraznit hodnotu: ${valueSign(v)} ${valueName(v).toLowerCase()}`, hl: { kind: 'value', v } as Highlight })) },
      { group: 'Linky (i další)', items: tags.lines.map((l) => ({ key: `l:${l.id}`, label: `Zvýraznit linku: ${l.name || 'Linka'}`, hl: { kind: 'line', id: l.id } as Highlight })) },
      ...this.workHighlightGroups(),
    ].filter((g) => g.items.length);
    const curKey = !x ? '' : x.kind === 'character' ? this.charKey(x) : x.kind === 'entity' ? `e:${x.id}` : x.kind === 'value' ? `v:${x.v}` : x.kind === 'line' ? `l:${x.id}` : x.kind === 'person' ? (x.mine ? 'me' : `p:${personKey(x.p)}`) : x.kind === 'status' ? `s:${x.id}` : '';
    const any = tagOpts.length > 0;
    sel.setAttribute('aria-label', 'Zvýraznit – ostatní kartičky se ztlumí');
    sel.title = any ? 'Zvýraznit kartičky s postavou (ve scéně nebo ve štítku), místem, hodnotou nebo linkou (ostatní se ztlumí)' : 'Ve scénáři zatím nemluví žádná postava a kartičky nemají štítky';
    sel.append(new Option(any ? 'Zvýraznit: nic' : 'Zvýraznit: není co', '', false, !curKey));
    const byKey = new Map<string, Highlight>();
    // With characters only, no group around them (as before the tags, #165).
    const flat = tagOpts.length === 1 && tagOpts[0].items === people;
    for (const g of tagOpts) {
      const og = flat ? sel : h('optgroup');
      if (og instanceof HTMLOptGroupElement) og.label = g.group;
      for (const it of g.items) {
        og.append(new Option(it.label, it.key, false, it.key === curKey));
        byKey.set(it.key, it.hl);
      }
      if (og !== sel) sel.append(og);
    }
    // A highlight no longer offered (gone from the script, its last card lost the tag): kept selected, 0 cards.
    if (curKey && x && !byKey.has(curKey)) {
      sel.append(new Option(`Zvýraznit: ${this.hlWhat(x).what}`, curKey, false, true));
      byKey.set(curKey, x);
    }
    // Set once all options are in (an option preselected inside an optgroup is not picked up everywhere).
    sel.value = curKey;
    sel.disabled = !any && !curKey;
    sel.addEventListener('change', () => {
      const to = byKey.get(sel.value);
      if (to) this.setHighlight(to);
      else if (this.hl && this.hl.kind !== 'chain') this.setHighlight(null);
    });
    const parts: HTMLElement[] = [sel];
    if (x && this.highlight()) {
      // The text is cut, never the ×; a narrow toolbar shows the short form (the full one in the tooltip).
      const chip = h('span', 'bb-hl-chip');
      chip.title = this.highlightText();
      chip.append(h('span', 'bb-hl-text bb-hl-long', this.highlightText()), h('span', 'bb-hl-text bb-hl-short', this.highlightText(true)));
      const off = btn('btn small-btn bb-hl-off', '×', 'Zrušit zvýraznění (Esc)');
      off.dataset.hl = 'off';
      off.addEventListener('click', () => this.setHighlight(null));
      chip.append(off);
      parts.push(chip);
    }
    box.replaceChildren(...parts);
    box.classList.toggle('on', parts.length > 1);
    if (focused) (box.querySelector<HTMLElement>(`[data-hl="${focused}"]`) ?? sel).focus();
  }

  /**
   * The highlighted character as the Bible has it now (#296): a name of the script that has become – or is no
   * longer – a Bible character's (added, renamed, an alias, deleted; also by a colleague) is that one character,
   * so the select, the chips and the lit cards agree. A Bible character known only from tags keeps its id.
   */
  private liveCharHl() {
    const x = this.hl;
    if (x?.kind !== 'character' || !x.name) return;
    const id = bibleCharacterOf(x.name, this.entities())?.id;
    if (id === x.id) return;
    this.hl = id ? { kind: 'character', name: x.name, id } : { kind: 'character', name: x.name };
    this.hlCache = undefined;
  }

  /** The highlight of a character of the script: its Bible character when it is one (#296). */
  private charHl(name: string): Highlight & { kind: 'character' } {
    const e = bibleCharacterOf(name, this.entities());
    return e ? { kind: 'character', name, id: e.id } : { kind: 'character', name };
  }

  /** One key per character (#296): the Bible character, else the name of the script. */
  private charKey(x: { name: string; id?: string }): string {
    return x.id ? `p:${x.id}` : `c:${x.name}`;
  }

  /** A highlighted character's name: as the Bible has it, else as the script. */
  private charName(x: { name: string; id?: string }): string {
    const e = x.id ? this.entities().find((y) => y.id === x.id) : undefined;
    return e?.name || x.name || 'Bez názvu';
  }

  /** „Postavy“ of a card: who speaks in its scenes; a name highlights that character (#165). */
  private charactersRow(b: Beat): HTMLElement {
    const row = h('div', 'bb-row bb-chars');
    row.append(h('span', 'bb-label-text', 'Postavy'));
    const names = charactersOfBeat(this.data, b, this.ctx.scenes);
    if (!names.length) {
      const known = scenesOfBeat(this.data, b).some((id) => this.ctx.scenes.some((s) => s.id === id));
      row.append(h('p', 'muted small', known ? 'Ve scénách kartičky nikdo nemluví.' : 'Kartička nemá scénu ve scénáři.'));
      return row;
    }
    const list = h('div', 'bb-chips');
    this.liveCharHl();
    for (const n of names) {
      const hl = this.charHl(n);
      const on = this.hl?.kind === 'character' && this.charKey(this.hl) === this.charKey(hl);
      const c = btn('btn small-btn bb-char', n, on ? 'Zrušit zvýraznění postavy' : `Zvýraznit kartičky s postavou ${n}`);
      c.setAttribute('aria-pressed', String(on));
      c.dataset.hlKey = `char:${n}`;
      c.addEventListener('click', () => this.setHighlight(on ? null : hl));
      list.append(c);
    }
    row.append(list);
    return row;
  }

  // ------------------------------------------------------------------ tags of cards (#256, D-143)

  /** The Project Bible's entries – read when drawn (a card's characters and places, #256). */
  private entities(): readonly BibleEntity[] {
    return this.ev.entities?.() ?? [];
  }

  /** A card's text with citations of research sources as labels (#286, D-194). */
  private citedText<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text: string): HTMLElementTagNameMap[K] {
    const c = this.ev.cites?.();
    if (!c) return h(tag, cls, text);
    return citedEl(tag, cls, c.project(), text);
  }

  /** A card's text as it reads (citations written out from their sources now). */
  private readText(text: string): string {
    const c = this.ev.cites?.();
    return c ? plainCiteText(c.project(), text) : text;
  }

  /**
   * A card's tags on the card in every view (#256): role, story value (a sign, never just colour), dots of
   * further lines and the names of characters and places. Hidden from screen readers – the card's name says
   * them (cardA11y). Null = no tags.
   */
  tagMarks(b: Beat): HTMLElement | null {
    const t = tagsOf(this.data, b.id);
    const ui = this.ev.workUi?.();
    // Who the card is assigned to and its status (#348, D-174) – with the tags, in every view.
    const work = ui ? markChips(ui.work(), boardMark(this.data, cardKey(b.id)), ui.me()) : null;
    const box = h('span', 'bb-tags');
    box.setAttribute('aria-hidden', 'true');
    if (!t) {
      if (!work) return null;
      box.append(work);
      return box;
    }
    const role = roleLabel(t.r);
    if (role) box.append(h('span', 'bb-tag-role', role));
    if (t.v) {
      const v = h('span', 'bb-tag-val', valueSign(t.v));
      v.dataset.v = t.v;
      v.title = `Hodnota příběhu: ${valueName(t.v).toLowerCase()}`;
      box.append(v);
    }
    for (const l of extraLines(this.data, b)) {
      const dot = h('span', 'bb-tag-line');
      dot.style.setProperty('--c', l.color);
      dot.title = `Další linka: ${l.name || 'Linka'}`;
      box.append(dot);
    }
    const ents = cardEntities(this.data, b, this.entities());
    if (ents.length) {
      const chars = ents.filter((x) => x.kind === 'character').map((x) => x.name || 'Bez jména');
      const places = ents.filter((x) => x.kind === 'location').map((x) => x.name || 'Bez názvu');
      box.append(h('span', 'bb-tag-ents', [chars.join(', '), places.join(', ')].filter(Boolean).join(' · ')));
    }
    if (work) box.append(work);
    return box.childElementCount ? box : null;
  }

  /** The tags' signature of a card (the canvas redraws a card when it changes). */
  tagSig(b: Beat): string {
    return tagsText(this.data, b, this.entities()) + JSON.stringify(extraLines(this.data, b).map((l) => l.color)) + this.workText(b) + (this.ev.workUi?.()?.work().statuses.find((x) => x.id === boardMark(this.data, cardKey(b.id))?.s)?.color ?? '');
  }

  /**
   * Every change of a card's tags goes through here (D-143): one step of the Beat Board's history; never while
   * the canvas is locked (the shared section may hold more – D-090). `focus` = the inspector's control to
   * give the focus back to after the redraw (its `data-tag-key`; of several the first one enabled – a full
   * „+ Postava ▾“ is disabled), `say` = what screen readers hear.
   */
  private tagEdit(fn: (d: BeatBoardData) => boolean, say = '', focus: string | string[] = ''): boolean {
    if (this.readOnly) return false;
    if (this.canvasLock) {
      this.lockedAttempt();
      return false;
    }
    this.record();
    if (!fn(this.data)) return false;
    const keys = (Array.isArray(focus) ? focus : [focus]).filter(Boolean);
    const back = keys.length > 0 && this.inspector.contains(document.activeElement);
    this.changed();
    if (back) {
      const usable = (el: HTMLElement | null | undefined): el is HTMLElement => !!el && !(el as HTMLButtonElement).disabled;
      const to = keys.map((k) => this.insBody.querySelector<HTMLElement>(`[data-tag-key="${CSS.escape(k)}"]`)).find(usable) ?? [...this.insBody.querySelectorAll<HTMLElement>('[data-tag-key]')].find(usable);
      to?.focus();
    }
    if (say) this.phLive.textContent = say;
    return true;
  }

  /** H / Shift+H (and the card menu): the next / previous story value of the cards – one step (#256). */
  /** `stay` = the inspector's control (its `data-tag-key`) that keeps the focus (H pressed on it, #293). */
  private cycleValue(ids: string[], dir: 1 | -1, stay?: string) {
    const first = ids.map((id) => this.beat(id)).find((b): b is Beat => !!b);
    if (!first) return;
    this.setValues(ids, nextValue(tagsOf(this.data, first.id)?.v, dir), stay);
  }

  private setValues(ids: string[], v: StoryValue | '', stay?: string) {
    this.tagEdit((d) => ids.map((id) => setValue(d, id, v)).some(Boolean), `Hodnota příběhu: ${valueName(v).toLowerCase()}${v ? ` (${valueSign(v)})` : ''}.`, stay ? [stay, `v:${v}`] : `v:${v}`);
  }

  /** The cards' tags in a card menu (#256): further lines, story value, role, characters and places. */
  private tagMenus(ids: string[]): MenuItem[] {
    const cards = ids.map((id) => this.beat(id)).filter((b): b is Beat => !!b);
    const off = this.readOnly || !cards.length;
    const all = (f: (b: Beat) => boolean) => cards.length > 0 && cards.every(f);
    const lines: MenuItem = {
      label: 'Další linky',
      disabled: off,
      submenu: this.data.lanes.map((l) => {
        const on = all((b) => hasLine(this.data, b, l.id) && (laneOf(this.data.lanes, b.laneId)?.id ?? b.laneId) !== l.id);
        const main = all((b) => (laneOf(this.data.lanes, b.laneId)?.id ?? b.laneId) === l.id);
        return {
          label: `${on ? '✓ ' : ''}${l.name || 'Linka'}`,
          disabled: main,
          hint: main ? 'hlavní' : undefined,
          action: () => this.tagEdit((d) => ids.map((id) => setExtraLine(d, id, l.id, !on)).some(Boolean), `${on ? 'Odebrána' : 'Přidána'} linka ${l.name || 'Linka'}.`),
        };
      }),
    };
    const cur = (v: StoryValue | '') => all((b) => (tagsOf(this.data, b.id)?.v ?? '') === v);
    const value: MenuItem = {
      label: 'Hodnota příběhu',
      disabled: off,
      submenu: [
        ...(['', ...STORY_VALUES] as (StoryValue | '')[]).map((v) => ({ label: `${cur(v) ? '✓ ' : ''}${valueName(v)}${v ? ` ${valueSign(v)}` : ''}`, action: () => this.setValues(ids, v) })),
        { separator: true, label: '' },
        { label: 'Další hodnota', hint: 'H', action: () => this.cycleValue(ids, 1) },
        { label: 'Předchozí hodnota', hint: 'Shift+H', action: () => this.cycleValue(ids, -1) },
      ],
    };
    const roleOn = (r: string) => all((b) => (tagsOf(this.data, b.id)?.r ?? '') === r);
    const role: MenuItem = {
      label: 'Strukturní role',
      disabled: off,
      submenu: [{ id: '', label: 'Žádná' }, ...STORY_ROLES].map((r) => ({
        label: `${roleOn(r.id) ? '✓ ' : ''}${r.label}`,
        action: () => this.tagEdit((d) => ids.map((id) => setRole(d, id, r.id)).some(Boolean), `Strukturní role: ${r.label.toLowerCase()}.`),
      })),
    };
    const ents = this.entities().filter((x) => x.kind === 'character' || x.kind === 'location');
    const entItem = (x: BibleEntity): MenuItem => {
      const on = all((b) => !!tagsOf(this.data, b.id)?.e?.includes(x.id));
      return {
        label: `${on ? '✓ ' : ''}${x.name || 'Bez názvu'}`,
        action: () => this.tagEdit((d) => ids.map((id) => setEntity(d, id, x.id, !on)).some(Boolean), `${on ? 'Odebráno' : 'Přidáno'}: ${x.name || 'Bez názvu'}.`),
      };
    };
    const chars = ents.filter((x) => x.kind === 'character');
    const places = ents.filter((x) => x.kind === 'location');
    const people: MenuItem = {
      label: 'Postavy a místa',
      disabled: off || !ents.length,
      hint: ents.length ? undefined : 'Bible je prázdná',
      submenu: ents.length
        ? [
            ...(chars.length ? [{ label: 'Postavy', disabled: true }, ...chars.map(entItem)] : []),
            ...(chars.length && places.length ? [{ separator: true, label: '' }] : []),
            ...(places.length ? [{ label: 'Místa', disabled: true }, ...places.map(entItem)] : []),
          ]
        : undefined,
    };
    return [lines, value, role, people, ...this.workMenus(ids.map(cardKey))];
  }

  // ------------------------------------------------------------------ assignments and statuses (#348, D-174)

  /**
   * Every change of a card's, act's or sequence's assignment or status goes through here: one step of the
   * Beat Board's history, never while the canvas is locked (as the tags, D-143 / D-090).
   */
  private setMarks(keys: string[], patch: MarkPatch, say: string): boolean {
    // The focus stays on the control that changed (a status picked in „Stav ▾“ – not „Přiřazeno ▾“).
    const focus = 's' in patch ? ['wk-status', 'wk-assign'] : ['wk-assign', 'wk-status'];
    return this.tagEdit((d) => keys.map((k) => setBoardMark(d, k, patch)).some(Boolean), say, focus);
  }

  /** „Přiřadit“ and „Stav“ for cards / acts / sequences (their mark keys) – the card menu, the inspector. */
  /**
   * The menus' WorkUi: „Přidat navržené stavy“ of a menu opened before the canvas got locked is refused as well
   * (as every change from the Beat Board while it is locked, D-090) – said, nothing added.
   */
  private menuWorkUi(): WorkUi | undefined {
    const ui = this.ev.workUi?.();
    if (!ui) return undefined;
    return {
      ...ui,
      addSuggested: () => {
        if (!this.canvasLock) return ui.addSuggested();
        this.lockedAttempt();
        return false;
      },
    };
  }

  private workMenus(keys: string[]): MenuItem[] {
    const ui = this.menuWorkUi();
    if (!ui || !keys.length) return [];
    const off = this.readOnly;
    const marks = keys.map((k) => boardMark(this.data, k));
    const first = marks[0];
    const allA = marks.every((m) => (m?.a ? first?.a && personKey(m.a) === personKey(first.a) : !first?.a)) ? first?.a : undefined;
    const allS = marks.every((m) => (m?.s ?? '') === (first?.s ?? '')) ? first?.s : undefined;
    // The locked canvas (D-090): as the inspector's „Přiřazeno ▾“ / „Stav ▾“ – no menu, only why (also „Přidat
    // navržené stavy“, which writes the project's statuses, not the canvas).
    if (!off && this.canvasLock) {
      const why = () => this.lockedAttempt();
      return [
        { separator: true, label: '' },
        { label: 'Přiřadit', action: why },
        { label: 'Stav', action: why },
      ];
    }
    return [
      { separator: true, label: '' },
      { label: 'Přiřadit', disabled: off, submenu: off ? undefined : assignItems(ui, allA, (p) => this.setMarks(keys, { a: p }, p ? `Přiřazeno: ${p.n}.` : 'Přiřazení zrušeno.')) },
      {
        label: 'Stav',
        disabled: off,
        submenu: off
          ? undefined
          : statusItems(
              ui,
              allS,
              (c) => {
                // Only existing statuses here: suggested ones are added first by their own item (D-174).
                if (typeof c !== 'string') return;
                const st = ui.work().statuses.find((x) => x.id === c);
                this.setMarks(keys, { s: c }, st ? `Stav: ${statusName(st)}.` : 'Stav zrušen.');
              },
              true,
            ),
      },
    ];
  }

  /** A card's assignment and status in words (its name for screen readers, the canvas' redraw signature). */
  private workText(b: Beat): string {
    return this.markWordsOf(cardKey(b.id));
  }
  /** The assignment and status of a card, an act or a sequence (its mark key) in words; '' = none. */
  private markWordsOf(key: string): string {
    const ui = this.ev.workUi?.();
    return ui ? markWords(ui.work(), boardMark(this.data, key), ui.me()) : '';
  }
  /** A sequence's assignment and status for a card's name: „ (stav: Hotovo)“; '' = none (#525 – the headings are hidden from screen readers). */
  private seqWords(id: string): string {
    const w = this.markWordsOf(seqKey(id));
    return w ? ` (${w})` : '';
  }
  /** … and as chips (an act's or a sequence's bar, #525 – as on the cards); null = none. */
  private markChipsOf(key: string): HTMLElement | null {
    const ui = this.ev.workUi?.();
    return ui ? markChips(ui.work(), boardMark(this.data, key), ui.me()) : null;
  }

  /** Puts „Práce“ into an inspector's parts – before its footer of actions, when it has one. */
  private addWorkSection(parts: HTMLElement[], key: string) {
    const sec = this.workSection(key);
    if (!sec) return;
    const foot = parts.length && parts[parts.length - 1].classList.contains('bb-ins-foot');
    parts.splice(foot ? parts.length - 1 : parts.length, 0, sec);
  }

  /** „Práce“ in the inspector of a card, an act or a sequence: who it is assigned to and its status. */
  private workSection(key: string): HTMLElement | null {
    const ui = this.menuWorkUi();
    if (!ui) return null;
    const sec = h('section', 'bb-work-sec');
    sec.setAttribute('aria-label', 'Přiřazení a stav');
    const m = boardMark(this.data, key);
    const me = ui.me();
    const st = ui.work().statuses.find((x) => x.id === m?.s);
    const locked = !!this.canvasLock;
    // The menu is named by its field („Stav“), not by the value on the button („Bez stavu ▾“).
    const mk = (tagKey: string, field: string, label: string, title: string, items: () => MenuItem[]) => {
      const b = menuButton(btn('btn small-btn wk-pick', label, title));
      b.dataset.tagKey = tagKey;
      b.setAttribute('aria-label', `${field}: ${label.replace(' ▾', '')}`); // „Bez stavu“ alone doesn't say of what (#598)
      b.disabled = this.readOnly;
      if (locked && !this.readOnly) b.title = `${title}\n${this.lockedText()}`;
      b.addEventListener('click', () => {
        if (locked) return this.lockedAttempt();
        const r = b.getBoundingClientRect();
        showContextMenu(r.left, r.bottom + 4, items(), { opener: b, label: field });
      });
      return b;
    };
    const who = mk('wk-assign', 'Přiřazeno', `${m?.a ? personLabel(m.a, me) : 'Nikomu'} ▾`, 'Přiřadit spolupracovníkovi', () => assignItems(ui, m?.a, (p) => this.setMarks([key], { a: p }, p ? `Přiřazeno: ${p.n}.` : 'Přiřazení zrušeno.')));
    const stat = mk('wk-status', 'Stav', `${st ? statusName(st) : 'Bez stavu'} ▾`, 'Stav (vlastní stavy projektu upravíte v Soubor › Úkoly a stavy…)', () =>
      statusItems(
        ui,
        m?.s,
        (c) => {
          if (typeof c !== 'string') return;
          const s2 = ui.work().statuses.find((x) => x.id === c);
          this.setMarks([key], { s: c }, s2 ? `Stav: ${statusName(s2)}.` : 'Stav zrušen.');
        },
        true,
      ),
    );
    if (st) {
      stat.classList.add('wk-has-status');
      stat.style.setProperty('--c', st.color);
    }
    sec.append(h('h4', '', 'Práce'), this.field('Přiřazeno', who), this.field('Stav', stat));
    return sec;
  }

  /** The groups „Přiřazení“ and „Stav“ of the highlight select (only what some card has; „Moje“ when I have a name). */
  private workHighlightGroups(): { group: string; items: { key: string; label: string; hl: Highlight }[] }[] {
    const ui = this.ev.workUi?.();
    if (!ui) return [];
    const me = ui.me();
    const marks = this.data.beats.map((b) => boardMark(this.data, cardKey(b.id))).filter((m): m is NonNullable<typeof m> => !!m);
    const people: { key: string; label: string; hl: Highlight }[] = [];
    if (me) people.push({ key: 'me', label: 'Zvýraznit moje kartičky', hl: { kind: 'person', p: me, mine: true } });
    for (const m of marks) {
      if (!m.a || isMine(m.a, me)) continue;
      const key = `p:${personKey(m.a)}`;
      if (!people.some((x) => x.key === key)) people.push({ key, label: `Zvýraznit přiřazené: ${m.a.n}`, hl: { kind: 'person', p: m.a } });
    }
    const used = new Set(marks.map((m) => m.s));
    const statuses = ui.work().statuses.filter((x) => used.has(x.id)).map((x) => ({ key: `s:${x.id}`, label: `Zvýraznit stav: ${statusName(x)}`, hl: { kind: 'status', id: x.id } as Highlight }));
    return [
      { group: 'Přiřazení', items: people },
      { group: 'Stav', items: statuses },
    ];
  }

  /** „Zvýraznit moje kartičky“ on / off (the palette, D-174); false = no name to know me by. */
  toggleMine(): boolean {
    const me = this.ev.workUi?.()?.me();
    if (!me) {
      // A dialog (read by itself): never also through the live line (#598).
      notify('Nejdřív nastavte své jméno (Soubor › Úkoly a stavy › Zvýraznit moje kartičky se na něj zeptá) – podle něj se poznají vaše kartičky.');
      return false;
    }
    this.setHighlight(this.hl?.kind === 'person' && this.hl.mine ? null : { kind: 'person', p: me, mine: true });
    return true;
  }

  /** The status filter's options (shown only when the project has statuses or a filter is on). */
  private statusFilterSelect(): HTMLSelectElement | null {
    const ui = this.ev.workUi?.();
    const list = ui?.work().statuses ?? [];
    // The filtered status was deleted (also by a colleague or Zpět): all statuses, and the screen reader hears it.
    if (this.statusFilter && this.statusFilter !== '-' && !list.some((x) => x.id === this.statusFilter)) this.statusFilterOff();
    if (!list.length && !this.statusFilter) {
      this.statusFilterEl = null;
      return null;
    }
    const f = h('select', 'bb-field bb-status-filter');
    f.setAttribute('aria-label', 'Zobrazit kartičky se stavem');
    f.title = 'Filtr stavu: ostatní kartičky se skryjí (jako filtr linek)';
    f.append(new Option('Všechny stavy', ''), ...list.map((x) => new Option(`Stav: ${statusName(x)}`, x.id)), new Option('Bez stavu', '-'));
    f.value = this.statusFilter;
    this.statusFilterEl = f;
    f.addEventListener('change', () => {
      this.statusFilter = f.value;
      // As the lane filter (#195): the cards it hides leave the selection – no key acts on a card unseen (#525).
      if (f.value) {
        for (const b of [...this.multi]) if (!this.statusShownId(b)) this.multi.delete(b);
        if (this.sel?.kind === 'beat' && !this.statusShownId(this.sel.id)) {
          const rest = [...this.multi].pop();
          this.sel = rest ? { kind: 'beat', id: rest } : null;
        }
      }
      this.render();
      const st = list.find((x) => x.id === f.value);
      this.phLive.textContent = !f.value ? 'Zobrazeny kartičky všech stavů.' : st ? `Zobrazeny jen kartičky se stavem ${statusName(st)}.` : 'Zobrazeny jen kartičky bez stavu.';
    });
    return f;
  }

  /** The tags of a card in the inspector (#256): further lines, story value, structural role, characters and places. */
  private tagsSection(beatId: string): HTMLElement {
    const sec = h('section', 'bb-tags-sec');
    sec.setAttribute('aria-label', 'Štítky kartičky');
    const b = this.beat(beatId);
    if (!b) return sec;
    const ro = this.readOnly;
    const locked = !!this.canvasLock;
    const lockNote = this.lockedText();
    const t = tagsOf(this.data, beatId) ?? {};
    const chipOf = (label: string, color: string | null, remove: (() => void) | null, removeName: string, key: string) => {
      const chip = h('span', 'bb-tag-chip');
      if (color) {
        chip.style.setProperty('--c', color);
        chip.append(h('span', 'bb-tag-dot'));
      }
      chip.append(h('span', 'bb-tag-name', label));
      if (remove && !ro) {
        const x = btn('bb-tag-x', '×', removeName);
        x.setAttribute('aria-label', removeName);
        x.dataset.tagKey = key;
        if (locked) x.title = lockNote;
        x.addEventListener('click', remove);
        chip.append(x);
      }
      return chip;
    };
    const addBtn = (label: string, title: string, key: string, items: () => MenuItem[], empty: boolean) => {
      const a = menuButton(btn('btn small-btn', label, title));
      a.dataset.tagKey = key;
      a.disabled = empty;
      if (locked) a.title = lockNote;
      a.addEventListener('click', () => {
        if (locked) return this.lockedAttempt();
        const r = a.getBoundingClientRect();
        showContextMenu(r.left, r.bottom + 4, items(), { opener: a });
      });
      return a;
    };

    // Further lines
    const linesRow = h('div', 'bb-row bb-tag-row');
    linesRow.append(h('span', 'bb-label-text', 'Další linky'));
    const lineChips = h('div', 'bb-chips');
    for (const l of extraLines(this.data, b)) {
      const name = l.name || 'Linka';
      lineChips.append(chipOf(name, l.color, () => this.tagEdit((d) => setExtraLine(d, beatId, l.id, false), `Odebrána linka ${name}.`, 'add-line'), `Odebrat linku ${name}`, `l:${l.id}`));
    }
    const free = this.data.lanes.filter((l) => !hasLine(this.data, b, l.id));
    if (!ro)
      lineChips.append(
        addBtn('+ Linka ▾', 'Kartička patří i do další dějové linky', 'add-line', () =>
          free.map((l) => ({ label: l.name || 'Linka', action: () => this.tagEdit((d) => setExtraLine(d, beatId, l.id, true), `Přidána linka ${l.name || 'Linka'}.`, ['add-line', `l:${l.id}`]) })), !free.length),
      );
    else if (!lineChips.childElementCount) lineChips.append(h('span', 'muted small', 'žádné'));
    linesRow.append(lineChips);

    // Story value: four states, the sign and the word (never just colour).
    const valRow = h('div', 'bb-row bb-tag-row');
    const valLabel = h('span', 'bb-label-text', 'Hodnota příběhu');
    valLabel.id = `bb-val-${beatId}`;
    const group = h('div', 'bb-seg bb-tag-values');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', valLabel.id);
    for (const v of ['', ...STORY_VALUES] as (StoryValue | '')[]) {
      const on = (t.v ?? '') === v;
      const name = valueName(v);
      const bt = btn('btn small-btn bb-tag-v', v ? valueSign(v) : 'Žádná', `${name} hodnota příběhu (H / Shift+H přepíná)`);
      bt.setAttribute('aria-label', v ? `${name} ${valueSign(v)}` : 'Žádná');
      bt.setAttribute('aria-pressed', String(on));
      bt.dataset.tagKey = `v:${v}`;
      if (v) bt.dataset.v = v;
      bt.disabled = ro;
      if (locked && !ro) bt.title = `${bt.title}\n${lockNote}`;
      bt.addEventListener('click', () => {
        if (!on) this.setValues([beatId], v);
      });
      group.append(bt);
    }
    valRow.append(valLabel, group);

    // Structural role
    const role = h('select', 'bb-field');
    role.dataset.tagKey = 'role';
    role.append(new Option('— žádná —', '', false, !t.r));
    for (const r of STORY_ROLES) role.append(new Option(r.label, r.id, false, r.id === t.r));
    if (t.r && !STORY_ROLES.some((r) => r.id === t.r)) role.append(new Option(roleLabel(t.r), t.r, false, true));
    role.disabled = ro;
    if (locked && !ro) role.title = lockNote;
    role.addEventListener('change', () => {
      if (!this.tagEdit((d) => setRole(d, beatId, role.value), `Strukturní role: ${roleLabel(role.value).toLowerCase() || 'žádná'}.`, 'role')) role.value = tagsOf(this.data, beatId)?.r ?? '';
    });
    followProject(role, () => (this.beat(beatId) ? (tagsOf(this.data, beatId)?.r ?? '') : undefined));

    // Characters and places of the Bible
    const entRow = h('div', 'bb-row bb-tag-row');
    entRow.append(h('span', 'bb-label-text', 'Postavy a místa'));
    const entChips = h('div', 'bb-chips');
    const has = new Set(t.e ?? []);
    for (const x of cardEntities(this.data, b, this.entities())) {
      const name = x.name || 'Bez názvu';
      const kind = x.kind === 'character' ? 'postava' : 'místo';
      const chip = chipOf(name, null, () => this.tagEdit((d) => setEntity(d, beatId, x.id, false), `Odebráno: ${name}.`, x.kind === 'character' ? 'add-char' : 'add-place'), `Odebrat ${kind === 'postava' ? 'postavu' : 'místo'} ${name}`, `e:${x.id}`);
      chip.classList.add(x.kind === 'character' ? 'is-char' : 'is-place');
      chip.prepend(h('span', 'bb-tag-kind', x.kind === 'character' ? 'Postava' : 'Místo'));
      entChips.append(chip);
    }
    const ents = this.entities();
    const pick = (kind: 'character' | 'location') => ents.filter((x) => x.kind === kind && !has.has(x.id));
    if (!ro) {
      const menu = (kind: 'character' | 'location') => () =>
        pick(kind).map((x) => ({ label: x.name || 'Bez názvu', action: () => this.tagEdit((d) => setEntity(d, beatId, x.id, true), `Přidáno: ${x.name || 'Bez názvu'}.`, [kind === 'character' ? 'add-char' : 'add-place', `e:${x.id}`]) }));
      entChips.append(
        addBtn('+ Postava ▾', 'Označit kartičku postavou z Bible', 'add-char', menu('character'), !pick('character').length),
        addBtn('+ Místo ▾', 'Označit kartičku místem z Bible', 'add-place', menu('location'), !pick('location').length),
      );
    } else if (!entChips.childElementCount) entChips.append(h('span', 'muted small', 'žádné'));
    entRow.append(entChips);
    if (!ents.some((x) => x.kind === 'character' || x.kind === 'location')) entRow.append(h('p', 'muted small', 'V Bibli zatím nejsou postavy ani místa – přidáte je v okně Bible.'));

    sec.append(h('h4', '', 'Štítky'), linesRow, valRow, this.field('Strukturní role', role), entRow);
    return sec;
  }

  /** „Řetěz“ of a card: its causes and effects along the links, nearest first (#166). */
  private chainSection(beatId: string): HTMLElement {
    const sec = h('section', 'bb-chain');
    sec.setAttribute('aria-label', 'Řetěz příčin a následků');
    sec.append(h('h4', '', 'Řetěz'));
    const c = chainOf(this.data, beatId);
    if (!c.before.length && !c.after.length && !c.open.length) {
      sec.append(h('p', 'muted small', 'Kartička není propojená s jinými – řetěz vznikne z vazeb.'));
      return sec;
    }
    const list = (title: string, steps: { id: string; depth: number }[]) => {
      if (!steps.length) return;
      sec.append(h('h5', 'bb-links-title', title));
      const ol = h('ol', 'bb-chain-list');
      for (const st of steps) {
        const li = h('li', st.depth > 1 ? 'far' : '');
        const name = this.beat(st.id)?.title || 'Bez názvu';
        const go = btn('btn small-btn bb-link-go', name, 'Přejít na kartičku');
        go.addEventListener('click', () => this.jumpToBeat(st.id));
        li.append(go);
        if (st.depth > 1) li.append(h('span', 'muted small', ` ${st.depth}. krok`));
        ol.append(li);
      }
      sec.append(ol);
    };
    list('Příčiny', c.before);
    list('Následky', c.after);
    if (c.open.length) sec.append(h('p', 'muted small', `Otevřené přípravy bez vyplacení: ${c.open.length}`));
    const on = this.hl?.kind === 'chain' && this.hl.id === beatId;
    const tog = btn('btn small-btn bb-chain-hl', on ? 'Zrušit zvýraznění' : 'Zvýraznit řetěz', on ? 'Zrušit zvýraznění řetězu (Esc)' : 'Zvýraznit tuto kartičku, její příčiny a následky; ostatní se ztlumí (Esc ruší)');
    tog.setAttribute('aria-pressed', String(on));
    tog.dataset.hlKey = 'chain';
    tog.addEventListener('click', () => this.setHighlight(on ? null : { kind: 'chain', id: beatId }));
    sec.append(tog);
    return sec;
  }

  /** „Vazby“ of one card (D-111): every link listed with a jump and a removal; new ones by choosing. */
  private linksSection(beatId: string): HTMLElement {
    const d = this.data;
    const ro = this.readOnly;
    const locked = !!this.canvasLock;
    const sec = h('section', 'bb-links');
    sec.setAttribute('aria-label', 'Vazby');
    sec.append(h('h4', '', 'Vazby'));
    const name = (id: string | undefined) => (id ? this.beat(id)?.title || 'Bez názvu' : '');
    const groups = linksOfBeat(d, beatId);
    const list = (title: string, links: ShownLink[], other: (l: ShownLink) => string | undefined) => {
      if (!links.length) return;
      sec.append(h('h5', 'bb-links-title', title));
      const ul = h('ul', 'bb-links-list');
      for (const l of links) {
        const li = h('li', 'bb-link' + (l.kind === 'setup' ? ' setup' : ''));
        li.dataset.link = l.id;
        const target = other(l);
        if (target) {
          const go = btn('btn small-btn bb-link-go', name(target), 'Přejít na kartičku');
          go.addEventListener('click', () => this.jumpToBeat(target));
          li.append(go);
        } else li.append(h('span', 'bb-link-open', 'zatím bez vyplacení'));
        const label = h('input', 'bb-field bb-link-label');
        label.value = l.label;
        limitChars(label, LINK_LABEL_MAX);
        label.placeholder = 'Popisek';
        label.setAttribute('aria-label', `Popisek vazby ${name(target) || 'bez vyplacení'}`);
        label.disabled = ro || locked;
        label.addEventListener('change', () => this.editLinks(() => setLinkLabel(this.data, l.id, label.value)));
        followProject(label, () => Object.values(linksOfBeat(this.data, beatId)).flat().find((x) => x.id === l.id)?.label);
        li.append(label);
        if (timeConflict(d, l)) {
          const where = hasChrono(d) ? 'v ději' : 'na časové ose';
          li.append(h('p', 'bb-link-warn small', l.kind === 'setup' ? `! Vyplacení je ${where} dřív než příprava.` : `! Následek je ${where} dřív než příčina.`));
        }
        if (!ro) {
          const acts = h('div', 'bb-actions');
          if (target) {
            const rev = btn('btn small-btn', 'Otočit', 'Otočit směr vazby');
            rev.disabled = locked;
            rev.addEventListener('click', () => this.editLinks(() => reverseLink(this.data, l.id)));
            acts.append(rev);
          }
          const rm = btn('btn small-btn', 'Odebrat', 'Odebrat vazbu');
          rm.disabled = locked;
          rm.addEventListener('click', () => this.editLinks(() => removeLink(this.data, l.id)));
          acts.append(rm);
          li.append(acts);
        }
        ul.append(li);
      }
      sec.append(ul);
    };
    list('Vede k (následek)', groups.leadsTo, (l) => l.to);
    list('Vychází z (příčina)', groups.comesFrom, (l) => l.from);
    list('Připravuje (vyplacení)', groups.setsUp, (l) => l.to);
    list('Vyplácí (přípravu)', groups.paysOff, (l) => l.from);
    if (!Object.values(groups).some((x) => x.length)) sec.append(h('p', 'muted small', 'Kartička zatím nemá žádné vazby. Na plátně je vytvoříte tažením z úchytu vybrané kartičky.'));
    if (!ro) {
      // Adding by choosing – also with the keyboard and a screen reader (D-111).
      const add = h('div', 'bb-link-add');
      add.dataset.together = add.dataset.key = 'add-link';
      const kind = h('select', 'bb-field');
      kind.setAttribute('aria-label', 'Druh nové vazby');
      kind.append(new Option('Vede k (následek)', 'cause'), new Option('Připravuje (vyplacení)', 'setup'));
      const to = h('select', 'bb-field');
      to.setAttribute('aria-label', 'Kartička na druhém konci');
      const fill = () => {
        const was = to.value;
        to.replaceChildren(new Option('— vyberte kartičku —', ''));
        if (kind.value === 'setup') to.append(new Option('(zatím bez vyplacení)', '*'));
        for (const x of this.data.beats) if (x.id !== beatId) to.append(new Option(x.title || 'Bez názvu', x.id));
        to.value = [...to.options].some((o) => o.value === was) ? was : '';
      };
      fill();
      kind.addEventListener('change', fill);
      to.addEventListener('focus', fill); // kept while all around it was drawn again: the cards there are now
      const ok = btn('btn small-btn', 'Přidat vazbu');
      kind.disabled = to.disabled = ok.disabled = locked;
      if (locked) ok.title = this.lockedText();
      ok.addEventListener('click', () => {
        if (!to.value) return to.focus();
        const k = kind.value as LinkKind;
        const target = to.value === '*' ? undefined : to.value;
        let made: string | null = null;
        this.editLinks(() => (made = addLink(this.data, beatId, target, k)));
        if (this.canvasLock || this.readOnly) return;
        if (!made) this.showNotice(target && !this.beat(target) ? 'Kartička mezitím zmizela.' : 'Taková vazba už existuje.');
        else this.inspector.querySelector<HTMLElement>('[data-key="add-link"] select')?.focus();
      });
      add.append(kind, to, ok);
      sec.append(add);
    }
    return sec;
  }

  // ------------------------------------------------------------------ sequences of acts (#253, D-142)

  /** Whether sequences can be edited now (not read-only, the canvas not locked – they are part of it). */
  private seqEditable(): boolean {
    if (this.readOnly) return false;
    if (this.canvasLock) {
      this.lockedAttempt();
      return false;
    }
    return true;
  }

  /**
   * Adds a sequence in act `actId` (default: the act under the playhead) at `rel` minutes from its start
   * (default: the playhead if it lies in that act, else the first free place), up to 10 minutes – clipped to
   * the free gap. Selects it and opens its name for typing. One step of Zpět.
   */
  private addSeqAt(actId?: string, rel?: number) {
    if (!this.seqEditable()) return;
    const ranges = actRanges(this.data);
    const r = actId ? ranges.find((x) => x.act.id === actId) : ranges[actIndexAt(this.data, this.playhead)];
    if (!r) return;
    if (Object.keys(this.data.canvas.seq ?? {}).length >= SEQ_MAX) return this.showNotice(`Projekt už má ${SEQ_MAX} sekvencí – víc jich nejde přidat.`);
    let t = rel ?? (this.playhead >= r.start && this.playhead < r.end ? this.playhead - r.start : 0);
    t = snap(t);
    // Inside another sequence (or less than the minimum left there): the first free gap of the act from its
    // start that is long enough – found by the gaps between the sequences, not by steps.
    const roomAt = (x: number) => {
      const g = freeGap(this.data, r.act.id, x);
      return !!g && g[1] - x >= SEQ_MIN_LENGTH;
    };
    if (!roomAt(t)) {
      const ends = [0, ...Object.values(this.data.canvas.seq ?? {}).filter((q) => q.a === r.act.id).map((q) => q.s + q.l)];
      t = ends.filter((x) => x < r.act.length && roomAt(x)).sort((a, b) => a - b)[0] ?? -1;
    }
    this.record();
    const id = t >= 0 ? addSequence(this.data, r.act.id, t, 10) : null;
    if (!id) return this.showNotice(`V aktu „${r.act.name || 'Akt'}“ už pro další sekvenci není místo.`);
    this.sel = { kind: 'seq', id };
    this.changed();
    this.focusInspector();
    this.say(`Sekvence přidána do aktu ${r.act.name || 'Akt'}.`);
  }

  /** Moves / resizes a sequence (clipped to its free gap) – one step of Zpět; `tag` joins repeated keys. */
  private setSeq(id: string, start: number, length: number, tag = '') {
    if (!this.seqEditable()) return;
    this.record(tag);
    if (setSeqSpan(this.data, id, start, length)) this.changed();
  }

  private deleteSeq(id: string) {
    if (!this.seqEditable()) return;
    const name = seqName(this.data.canvas.seq?.[id]);
    this.record();
    if (!removeSequence(this.data, id)) return;
    if (this.sel?.kind === 'seq' && this.sel.id === id) this.sel = null;
    this.changed();
    this.say(`Sekvence ${name} smazána, kartičky zůstaly. Zpět: Ctrl+Z.`);
  }

  /** A sentence for screen readers (the board's live region). */
  private say(text: string) {
    this.phLive.textContent = text;
  }

  /** The menu of a sequence: its commands with their keys (the list of commands, #252 rules). */
  private seqMenu(id: string, x: number, y: number, opener?: HTMLElement) {
    const r = this.seqRange(id);
    if (!r) return;
    const q = r.entry;
    const off = this.readOnly || !!this.canvasLock;
    // From where the sequence is when the item is chosen (#575), not where it was when the menu opened.
    const by = (start: number, length: number) => {
      const now = this.seqRange(id)?.entry;
      if (now) this.setSeq(id, now.s + start, now.l + length);
    };
    const items: MenuItem[] = [
      { label: 'Upravit sekvenci…', hint: 'Enter', action: () => { this.select({ kind: 'seq', id }); this.focusInspector(); } },
      { label: 'Posunout dřív o 0,5 min', hint: 'Alt+←', disabled: off, action: () => by(-0.5, 0) },
      { label: 'Posunout později o 0,5 min', hint: 'Alt+→', disabled: off, action: () => by(0.5, 0) },
      { label: 'Zkrátit o 0,5 min', hint: 'Alt+Shift+←', disabled: off, action: () => by(0, -0.5) },
      { label: 'Prodloužit o 0,5 min', hint: 'Alt+Shift+→', disabled: off, action: () => by(0, 0.5) },
      { label: 'Smazat sekvenci (kartičky zůstanou)', hint: 'Delete', disabled: off, action: () => this.deleteSeq(id) },
    ];
    showContextMenu(x, y, items, { label: `Sekvence ${seqName(q)}`, ...(opener ? { opener } : {}) });
  }

  private seqKey(e: KeyboardEvent, id: string, el: HTMLElement) {
    const q = this.seqRange(id)?.entry;
    if (!q) return;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === 'Enter') {
      handled();
      this.select({ kind: 'seq', id });
      this.focusInspector();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      handled();
      this.deleteSeq(id);
      // The block is gone: the focus to the board (never lost on the page, #292).
      if (!this.timelineHost.contains(document.activeElement)) this.host.focus({ preventScroll: true });
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      handled();
      const d = e.key === 'ArrowLeft' ? -0.5 : 0.5;
      if (e.shiftKey) this.setSeq(id, q.s, q.l + d, `seq-len:${id}`);
      else this.setSeq(id, q.s + d, q.l, `seq-move:${id}`);
      this.focusSeq(id);
    }
    // The menu key / Shift+F10 come as the system's contextmenu event (as for cards, #195) – not here, or the
    // menu would open twice.
  }

  /** Focuses a sequence's block on the timeline (after a redraw replaced it); never scrolls the view. */
  private focusSeq(id: string) {
    this.timelineHost.querySelector<HTMLElement>(`.tl-seq[data-seq="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }

  /** The sequences row of the timeline: one block per sequence of its act, „+“ to add one at the playhead. */
  private seqRow(z: number): HTMLElement {
    const head = h('div', 'tl-seq-head');
    head.append(h('span', 'tl-head-label', 'Sekvence'));
    if (!this.readOnly) {
      const add = btn('tl-seq-add', '+', 'Přidat sekvenci do aktu v místě playheadu');
      add.setAttribute('aria-label', '+ Sekvence');
      add.addEventListener('click', () => this.addSeqAt());
      head.append(add);
    }
    const row = this.row('tl-seqs', head);
    const track = row.querySelector<HTMLElement>('.tl-track')!;
    for (const r of seqRanges(this.data)) {
      if (r.outside) continue;
      const el = h('div', 'tl-seq' + (r.overlap ? ' overlap' : '') + (this.sel?.kind === 'seq' && this.sel.id === r.id ? ' selected' : ''));
      el.dataset.seq = r.id;
      el.style.left = `${r.start * z}px`;
      el.style.width = `${Math.max(4, (r.end - r.start) * z)}px`;
      el.style.setProperty('--c', this.data.acts[r.actIndex]?.color ?? ACT_COLORS[0]);
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
      const name = seqName(r.entry);
      el.append(h('span', 'tl-seq-name', (r.overlap ? '⚠ ' : '') + name));
      // The sequence's assignment and status (#348, D-174) on its bar as on the cards (#525).
      const work = this.markChipsOf(seqKey(r.id));
      if (work) el.append(work);
      const words = this.markWordsOf(seqKey(r.id));
      el.setAttribute('aria-label', `Sekvence ${name}, ${fmtMin(r.start)}–${fmtMin(r.end)} min${r.overlap ? ', překrývá jinou sekvenci' : ''}${words ? `, ${words}` : ''}`);
      const keys = this.readOnly ? 'Enter: podrobnosti' : 'Enter: upravit · Alt+←/→: posun · Alt+Shift+←/→: délka · Delete: smazat · tažením posun, za pravý okraj délka';
      el.title = `${name} · ${fmtMin(r.start)}–${fmtMin(r.end)} min${words ? ` · ${words}` : ''}${r.overlap ? '\n⚠ Překrývá se s jinou sekvencí (vzniklo souběžnou úpravou) – upravte začátek nebo délku.' : ''}\n${keys}`;
      el.setAttribute('aria-keyshortcuts', 'Enter Delete Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight');
      const id = r.id;
      // The click selects the block and the focus stays on it (#292): the redraw replaces the element, so its
      // successor gets the focus – Alt+arrows and Delete act at once; only Enter goes to the inspector.
      el.addEventListener('click', () => {
        this.select({ kind: 'seq', id });
        this.focusSeq(id);
      });
      el.addEventListener('keydown', (e) => this.seqKey(e, id, el));
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.seqDragging) return;
        // By the keyboard (the menu key / Shift+F10: no right button) the menu opens at the block.
        if (e.button !== 2) {
          const b = el.getBoundingClientRect();
          this.seqMenu(id, b.left + 8, b.bottom - 4, el);
        } else this.seqMenu(id, e.clientX, e.clientY, el);
      });
      if (!this.readOnly) {
        const edge = h('span', 'tl-seq-edge');
        el.append(edge);
        this.seqDrag(el, id, z);
      }
      track.append(el);
    }
    return row;
  }

  /**
   * Dragging a sequence (its body moves it, its right edge sets its length): previewed, applied once on
   * release. Not while the canvas is locked; the board is busy meanwhile (no redraw by a colleague's change).
   */
  private seqDrag(el: HTMLElement, id: string, z: number) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation(); // never the timeline's own drags
      const q = this.seqRange(id)?.entry;
      if (!q || this.seqDragging || !this.seqEditable()) return;
      const resize = (e.target as HTMLElement).classList.contains('tl-seq-edge');
      const x0 = e.clientX;
      const left0 = parseFloat(el.style.left);
      const width0 = parseFloat(el.style.width);
      let moved = false;
      let d = 0;
      this.seqDragging = true;
      el.setPointerCapture?.(e.pointerId);
      const move = (ev: PointerEvent) => {
        d = snap((ev.clientX - x0) / z);
        if (!moved && Math.abs(ev.clientX - x0) < 4) return;
        moved = true;
        if (resize) el.style.width = `${Math.max(4, width0 + d * z)}px`;
        else el.style.left = `${left0 + d * z}px`;
      };
      const end = (apply: boolean) => {
        if (!this.seqDragging) return;
        this.seqDragging = false;
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', cancel);
        el.removeEventListener('lostpointercapture', cancel);
        if (apply && moved && d) {
          if (resize) this.setSeq(id, q.s, q.l + d);
          else this.setSeq(id, q.s + d, q.l);
        }
        // Always drawn anew: clipped to the free gap, or the preview put back when nothing was applied.
        if (this.pendingExternal) this.refreshExternal(); // colleagues' changes waited for the release
        else if (moved) this.renderMain();
        // The block dragged keeps the focus across the redraw (#292).
        if (moved) this.focusSeq(id);
      };
      const up = () => end(true);
      const cancel = () => end(false);
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', cancel);
      el.addEventListener('lostpointercapture', cancel);
    });
  }

  /** The sequences of an act in its inspector, with „+ Sekvence“. */
  private actSeqSection(actId: string): HTMLElement {
    const sec = h('div', 'bb-seq-sec');
    sec.append(h('h4', 'bb-label-text', 'Sekvence'));
    const mine = seqRanges(this.data).filter((r) => r.entry.a === actId);
    if (!mine.length) sec.append(h('p', 'muted small', 'Akt zatím nemá sekvence – pojmenované úseky aktu (např. „Útěk z města“).'));
    else {
      const list = h('ul', 'bb-seq-list');
      for (const r of mine) {
        const li = h('li');
        const note = r.outside ? ' (mimo délku aktu)' : r.overlap ? ' (⚠ překryv)' : '';
        const go = btn('btn small-btn', `${seqName(r.entry)}${note}`, `${fmtMin(r.entry.s)}–${fmtMin(r.entry.s + r.entry.l)} min od začátku aktu`);
        go.addEventListener('click', () => this.select({ kind: 'seq', id: r.id }));
        li.append(go);
        list.append(li);
      }
      sec.append(list);
    }
    if (!this.readOnly) {
      const add = btn('btn small-btn', '+ Sekvence', 'Přidat sekvenci do tohoto aktu (v místě playheadu, je-li v aktu)');
      add.disabled = !!this.canvasLock;
      add.addEventListener('click', () => this.addSeqAt(actId));
      sec.append(add);
    }
    return sec;
  }

  private seqInspector(id: string, close: HTMLElement) {
    const r = this.seqRange(id);
    if (!r) return this.insBody.replaceChildren(close);
    const q = r.entry;
    const act = this.data.acts[r.actIndex];
    const off = this.readOnly || !!this.canvasLock;
    const parts: HTMLElement[] = [close, h('h3', '', 'Sekvence')];
    const name = this.textInput(q.n ?? '', (v) => void renameSequence(this.data, id, v), () => {
      const now = this.seqRange(id)?.entry;
      return now && (now.n ?? '');
    }, false, 'bb-title-input');
    this.ofItem(name, 'bseq', { id, ...q }, 'n');
    name.maxLength = SEQ_NAME_MAX * 4; // cut to the limit by the validation as the user sees it
    name.placeholder = 'Bez názvu';
    name.disabled = off;
    parts.push(this.field('Název', name));
    parts.push(h('p', 'muted small', `Akt: ${act?.name || 'Akt'}`));
    // The other end as the sequence has it now (#572): a collaborator may have changed it since this was drawn.
    const span = (f: (now: { s: number; l: number }) => void) => {
      const now = this.seqRange(id)?.entry;
      if (now) f(now);
    };
    const start = this.numInput(q.s, 0, (v) => span((now) => setSeqSpan(this.data, id, v, now.l)), () => this.seqRange(id)?.entry.s);
    const len = this.numInput(q.l, 0.5, (v) => span((now) => setSeqSpan(this.data, id, now.s, v)), () => this.seqRange(id)?.entry.l);
    start.disabled = len.disabled = off;
    parts.push(this.field('Začátek v aktu (min)', start), this.field('Délka (min)', len));
    const n = this.data.beats.filter((b) => seqOfBeat(this.data, b) === id).length;
    parts.push(h('p', 'muted small', `${fmtMin(r.start)}–${fmtMin(r.end)} min · ${n} ${n === 1 ? 'beat' : n >= 2 && n <= 4 ? 'beaty' : 'beatů'}. Kartička patří do sekvence podle času; v osnově jsou pod jejím názvem.`));
    if (r.overlap) parts.push(h('p', 'small bb-pace-note', '⚠ Překrývá se s jinou sekvencí téhož aktu (vzniklo souběžnou úpravou). Kartičky v překryvu patří dřívější sekvenci – upravte začátek nebo délku.'));
    if (r.outside) parts.push(h('p', 'small bb-pace-note', 'Sekvence leží za koncem zkráceného aktu – po jeho prodloužení se zase ukáže.'));
    if (!this.readOnly) {
      const actions = h('div', 'bb-actions bb-ins-foot');
      const del = btn('btn small-btn danger', 'Smazat sekvenci', 'Kartičky zůstanou (Delete na sekvenci na časové ose)');
      del.disabled = !!this.canvasLock;
      del.addEventListener('click', () => this.deleteSeq(id));
      actions.append(del);
      parts.push(actions);
    }
    this.addWorkSection(parts, seqKey(id));
    this.insBody.replaceChildren(...parts);
  }

  private actInspector(a: StoryAct, close: HTMLElement) {
    const ro = this.readOnly;
    const i = this.data.acts.indexOf(a);
    const r = actRanges(this.data)[i];
    const n = this.data.beats.filter((b) => actIndexAt(this.data, b.start) === i).length;
    // Written to the CURRENT act with this id (collaborators' changes may replace the objects).
    const actId = a.id;
    const at = () => this.data.acts.findIndex((x) => x.id === actId);
    const parts: HTMLElement[] = [close, h('h3', '', this.season?.word() ?? 'Akt')];
    parts.push(
      this.field(
        'Název',
        this.ofItem(this.textInput(
          a.name,
          (v) => {
            const x = this.data.acts[at()];
            if (x) x.name = stripInvisible(v);
          },
          () => this.data.acts[at()]?.name,
          false,
          'bb-title-input',
        ), 'acts', a, 'name'),
      ),
    );
    parts.push(this.field('Délka (min)', this.numInput(a.length, 1, (v) => at() >= 0 && resizeAct(this.data, at(), v), () => this.data.acts[at()]?.length, ['acts', a.id, 'length'])));
    parts.push(h('p', 'muted small', `${fmtMin(r.start)}–${fmtMin(r.end)} min · ${n} ${n === 1 ? 'beat' : n >= 2 && n <= 4 ? 'beaty' : 'beatů'}. Pozdější beaty se při změně délky posunou s aktem.`));
    // Pace of the act (#161): the script against the plan, and the cards whose pace is off.
    if (this.ctx.scenes.length) {
      const ap = actPaces(this.data, this.ctx.scenes, this.times(), this.paceIdx())[i];
      if (ap) {
        const sec = h('div', 'bb-pace-sec');
        sec.append(
          h('h4', 'bb-label-text bb-pace-h', 'Tempo'),
          h(
            'p',
            'small' + (ap.over ? ' bb-pace-note' : ' muted'),
            ap.scenes
              ? `${ap.over ? '▲ ' : ''}${this.actPaceText(ap.real, ap.plan, ap.over)} · ${ap.scenes} ${ap.scenes === 1 ? 'scéna' : ap.scenes >= 2 && ap.scenes <= 4 ? 'scény' : 'scén'}.`
              : `Plán ${fmtMin(ap.plan)} min. Žádná scéna scénáře se k aktu zatím nepočítá.`,
          ),
        );
        const off = offCardsOfAct(this.data, i, this.times(), this.paceIdx());
        if (off.length) {
          const list = h('ul', 'bb-pace-cards');
          list.setAttribute('aria-label', 'Kartičky s jiným tempem než v plánu');
          for (const c of off) {
            const li = h('li');
            const go = btn('btn small-btn', `± ${c.title || 'Bez názvu'}`, paceText(beatPace(this.data, c, this.times(), this.paceIdx())!));
            go.addEventListener('click', () => this.jumpToBeat(c.id));
            li.append(go);
            list.append(li);
          }
          sec.append(list);
        }
        parts.push(sec);
      }
    }
    parts.push(this.actSeqSection(actId));
    const colorRow = h('div', 'bb-row');
    colorRow.append(
      h('span', 'bb-label-text', 'Barva'),
      this.swatches(a.color, ACT_COLORS, (c) => {
        const x = this.data.acts[at()];
        if (x) x.color = c;
      }),
    );
    parts.push(colorRow);
    if (!ro) {
      const actions = h('div', 'bb-actions bb-ins-foot');
      const after = btn('btn small-btn', this.season?.word() ? '+ Epizoda za touto' : '+ Akt za tímto');
      after.addEventListener('click', () => {
        if (at() < 0) return;
        this.record();
        const na = addAct(this.data, at());
        this.nameEpisode(na);
        this.sel = { kind: 'act', id: na.id };
        this.changed();
        this.focusInspector();
      });
      actions.append(after);
      if (this.data.acts.length > 1) {
        const ep = this.season?.word();
        const del = btn('btn small-btn danger', ep ? 'Smazat epizodu' : 'Smazat akt');
        del.addEventListener('click', async () => {
          // A season's episode with its script (#361): the script stays, its cards keep coming back to the season.
          const made = ep ? this.season?.colNote(a.id) === 'Scénář vytvořen' : false;
          const why = made ? '\n\nEpizoda už má scénář: jeho soubor zůstane a propojené kartičky se do série dál převezmou.' : '';
          const count = () => this.data.beats.filter((b) => actIndexAt(this.data, b.start) === at()).length;
          const still = sameProjectStill();
          // The act as it is after the question (#575): its cards stay, its name and sequences go.
          const now = () => {
            const x = still() ? this.data.acts[at()] : undefined;
            return x && [x.name, x.length, Object.entries(this.data.canvas.seq ?? {}).filter(([, q]) => q.a === actId)];
          };
          const text = () => `Smazat „${iso(this.data.acts[at()]?.name ?? a.name)}“? ${ep ? 'Její kartičky zůstanou a přesunou se na začátek místa, kde epizoda byla.' : 'Jeho beaty zůstanou a přesunou se na začátek místa, kde akt byl.'}${why}`;
          if (count() || made) {
            const answer = await askDelete({ now, text, readOnly: () => this.readOnly });
            if (!goesOn(answer, (t) => this.showNotice(t))) return;
          }
          if (at() < 0 || !still()) return;
          this.record();
          removeAct(this.data, at());
          this.sel = null;
          this.changed();
        });
        actions.append(del);
      }
      parts.push(actions);
    }
    this.addWorkSection(parts, actKey(actId));
    this.insBody.replaceChildren(...parts);
  }

  /**
   * A long press with a finger or a pen (#195): the menu of the card (timeline, acts) or the lane's head
   * (timeline) – WebKit on the iPad sends no contextmenu. As on the canvas (D-060 (5)): 400 ms without moving,
   * the menu opens while still held; the press's drag ends then. In the acts a finger picks the card up
   * (multisort): there the menu comes when it is lifted without moving (onHold) – only a pen is timed here.
   */
  private startPressMenu(e: PointerEvent) {
    this.press?.stop();
    if (e.pointerType === 'mouse' || e.button !== 0 || this.mode === 'canvas') return;
    if (this.mode === 'acts' && e.pointerType === 'touch') return;
    const t = e.target as HTMLElement;
    const card = t.closest<HTMLElement>('.tl-beat, .ab-card');
    const head = this.mode === 'timeline' ? t.closest<HTMLElement>('[data-lane-head]') : null;
    const id = card?.dataset.beat ?? card?.dataset.id ?? head?.dataset.laneHead;
    if (!id || !(this.timelineHost.contains(t) || this.actsHost.contains(t))) return;
    const pid = e.pointerId;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const mode = this.mode;
    const move = (ev: PointerEvent) => ev.pointerId === pid && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8 && stop();
    const end = (ev: PointerEvent) => ev.pointerId === pid && stop();
    const timer = window.setTimeout(() => {
      stop();
      // The press became a drag meanwhile (the timeline's drag measures 4 px): no menu.
      if (this.drag?.moved || this.actsDnd.isDragging()) return;
      // Another view meanwhile (a second finger on the bar): the press is not this one's any more.
      if (this.mode !== mode || !this.visible) return;
      // The held press moves nothing after the menu: the timeline's drag and a pen's in the acts end (G4).
      this.drag = null;
      this.actsDnd.cancel();
      this.menuAt = performance.now();
      // The press's click after the lift must not select / redraw under the menu.
      const lifted = (ev: PointerEvent) => {
        if (ev.pointerId !== pid) return;
        window.removeEventListener('pointerup', lifted, true);
        window.removeEventListener('pointercancel', lifted, true);
        const swallow = (c: Event) => {
          c.stopPropagation();
          c.preventDefault();
        };
        window.addEventListener('click', swallow, true);
        window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      };
      window.addEventListener('pointerup', lifted, true);
      window.addEventListener('pointercancel', lifted, true);
      if (card) this.cardContextMenu(id, x0, y0, this.host);
      else this.laneContextMenu(id, x0, y0);
    }, LONG_PRESS_MS);
    const stop = () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      if (this.press?.id === pid) this.press = null;
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);
    this.press = { id: pid, stop };
  }

  /**
   * The menu of a card from the keyboard without the menu key or F10 (#294): `card` = the focused card, else
   * the selected one in the view shown. The view's own contextmenu (timeline, acts, canvas) opens it at the
   * card, as for the menu key – one menu, the same items. False = no card shown (none selected, the
   * treatment, hidden by the lane filter).
   */
  private openCardMenuByKey(card?: HTMLElement | null): boolean {
    let el = card ?? null;
    if (!el && this.sel?.kind === 'beat') {
      const id = CSS.escape(this.sel.id);
      el =
        this.mode === 'timeline'
          ? this.timelineHost.querySelector<HTMLElement>(`.tl-beat[data-beat="${id}"]`)
          : this.mode === 'acts'
            ? this.actsHost.querySelector<HTMLElement>(`.ab-card[data-id="${id}"]`)
            : this.mode === 'canvas'
              ? this.canvas.el.querySelector<HTMLElement>(`.cv-card[data-id="${id}"]`)
              : null;
    }
    if (!el) return false;
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0, clientX: r.left + 8, clientY: r.bottom - 4 }));
    return true;
  }

  /** Right click / the menu key on the timeline or in the acts: a card's or a lane's menu (#195). */
  private onViewMenu(e: MouseEvent) {
    const t = e.target as HTMLElement;
    // The menu key / Shift+F10 on a button of the inspector (#294): the menu of the card it shows – a right
    // click (button 2) and a long press there keep the system's menu; text fields keep theirs.
    if (e.button !== 2 && !e.ctrlKey && performance.now() - this.keyAt < 1000 && this.inspector.contains(t) && t.closest('button')) {
      if (this.openCardMenuByKey()) e.preventDefault();
      return;
    }

    // The canvas has its own menu (D-102); the bar and the inspector keep the system one.
    if (e.defaultPrevented || this.mode === 'canvas' || this.mode === 'treatment') return;
    const view = this.mode === 'timeline' ? this.timelineHost : this.actsHost;
    if (t !== this.host && !view.contains(t)) return;
    if (t.closest('input, textarea, select')) return;
    // The system's menu of a long press that opened ours already (Android): not a second one. While a finger
    // / pen is still held (or a card is picked up in the acts) its long press decides, as on the canvas –
    // only a pen's barrel button (button 2) is the menu at once, and the press then waits for nothing more.
    if (performance.now() - this.menuAt < MENU_ECHO_MS || (this.press && e.button !== 2) || this.actsDnd.isDragging()) {
      e.preventDefault();
      return;
    }
    this.press?.stop();
    const head = t.closest<HTMLElement>('[data-lane-head]');
    const card = t.closest<HTMLElement>('.tl-beat, .ab-card');
    const id = card?.dataset.beat ?? card?.dataset.id;
    // The menu key / Shift+F10 (no right button – on the board or a focused card, #195): the menu opens at
    // the element then (the browser's coordinates for a key are not the card's).
    const byKey = t === this.host || e.button !== 2;
    const at = (el: HTMLElement) => {
      if (!byKey) return { x: e.clientX, y: e.clientY };
      const r = el.getBoundingClientRect();
      return { x: r.left + 8, y: r.bottom - 4 };
    };
    if (head) {
      e.preventDefault();
      const p = at(head);
      this.laneContextMenu(head.dataset.laneHead!, p.x, p.y);
    } else if (card && id) {
      e.preventDefault();
      const p = at(card);
      // By the keyboard on a focused card: the focus goes back to it (G4), else to the board.
      this.cardContextMenu(id, p.x, p.y, byKey && t === card ? card : this.host);
    } else if (byKey && this.sel?.kind === 'beat') {
      // The menu key with a card selected (the board has the focus): that card's menu.
      const el = view.querySelector<HTMLElement>(`[data-beat="${CSS.escape(this.sel.id)}"], .ab-card[data-id="${CSS.escape(this.sel.id)}"]`);
      if (!el) return;
      e.preventDefault();
      const p = at(el);
      this.cardContextMenu(this.sel.id, p.x, p.y, this.host);
    }
  }

  /**
   * The second press on the same thing within the system's double-click time (≈ 500 ms) and 8 px: a
   * double click / tap. Counted by the board, since its views redraw after the first press.
   */
  private isDoublePress(e: MouseEvent, what: string): boolean {
    const now = e.timeStamp || performance.now();
    const last = this.lastPress;
    const double = !!last && last.what === what && now - last.t < 500 && Math.hypot(e.clientX - last.x, e.clientY - last.y) <= 8;
    this.lastPress = double ? null : { what, t: now, x: e.clientX, y: e.clientY };
    return double;
  }

  /** A lane one place up (-1) or down (1) – the inspector and the lane's menu (#195). */
  private moveLane(id: string, dir: -1 | 1) {
    const j = this.data.lanes.findIndex((x) => x.id === id);
    if (this.readOnly || j < 0 || j + dir < 0 || j + dir >= this.data.lanes.length) return;
    this.record();
    this.data.lanes.splice(j + dir, 0, ...this.data.lanes.splice(j, 1));
    this.changed();
    this.phLive.textContent = `Linka ${this.lane(id)?.name || 'Linka'}: ${j + dir + 1}. z ${this.data.lanes.length}`;
  }

  /** What is lost with a card (deleteBeats), not its place: its texts, discussion, image, scenes, links and tags. */
  private cardWork(b: Beat): unknown {
    return [b.title, b.text, b.comments, b.image ?? '', b.sceneId ?? '', moreScenes(this.data, b.id), shownLinks(this.data).filter((l) => l.from === b.id || l.to === b.id).map((l) => l.id).sort(), tagsOf(this.data, b.id) ?? null];
  }

  /** The cards and scenes of a lane now: what deleting it with its cards would take. */
  private laneContent(id: string): Map<string, string> {
    const lines = lineMap(this.data.lanes);
    return new Map([
      ...this.data.beats.filter((b) => b.laneId === id).map((b): [string, string] => [b.id, stableStringify(this.cardWork(b))]),
      ...this.ctx.scenes.filter((s) => s.color && lines.get(s.color)?.id === id).map((s): [string, string] => [`scene:${s.id}`, '']),
    ]);
  }

  /**
   * Deletes a lane; its cards go to `moveTo`, or with it (null). `seen` = its content when the menu offering it
   * opened: a card or a scene a collaborator added, or a card they wrote into since, never goes unseen (#575).
   * `say` = where a refusal is said.
   */
  private dropLane(id: string, moveTo: string | null, seen?: Map<string, string>, say = (text: string) => this.showNotice(text)) {
    if (!moveTo && seen && [...this.laneContent(id)].some(([b, was]) => seen.get(b) !== was)) return say('Kolega mezitím změnil obsah této linky – nic se nesmazalo. Zkuste to znovu.');
    // The target may be gone meanwhile (a collaborator): its cards never go to a lane that isn't there.
    if (this.readOnly) return say(NOW_READONLY); // since its menu opened
    if (!this.lane(id)) return say('Linku mezitím smazal kolega.');
    if (moveTo && !this.lane(moveTo)) return say('Cílovou linku mezitím smazal kolega – nic se nesmazalo. Zkuste to znovu.');
    if (this.data.lanes.length <= 1 || moveTo === id) return;
    this.record();
    // Its cards placed by hand on the canvas go with them into the target's band, as with a new line
    // (D-102 (a)); never while the canvas is locked (D-090).
    const before = moveTo && !this.canvasLock ? autoLayout(this.data).lanes : null;
    const from = new Map(this.data.beats.filter((b) => b.laneId === id).map((b) => [b.id, id]));
    removeLane(this.data, id, moveTo);
    if (before) followLanes(this.data, before, from);
    // A filter for this lane goes with it (syncLaneFilter, on the redraw).
    this.sel = null;
    this.changed();
  }

  /** The scenes of the script in a line (its id or an alias, D-132). */
  private sceneCount(id: string): number {
    const lines = lineMap(this.data.lanes);
    return this.ctx.scenes.filter((s) => s.color && lines.get(s.color)?.id === id).length;
  }

  /**
   * Where the cards and scenes of a deleted line go (a menu, D-132); null = nothing is in the line (deleted
   * without asking). Moving takes both along (the scenes through the line's aliases); deleting deletes the
   * cards, the scenes keep their text and show no line. One undo step either way.
   */
  private laneDeleteItems(id: string, say?: (text: string) => void): MenuItem[] | null {
    const count = this.data.beats.filter((b) => b.laneId === id).length;
    const scenes = this.sceneCount(id);
    if (!count && !scenes) return null;
    const seen = this.laneContent(id);
    const what = [count ? plural(count, 'beat', 'beaty', 'beatů') : '', scenes ? plural(scenes, 'scénu', 'scény', 'scén') : ''].filter(Boolean).join(' a ');
    return [
      ...this.data.lanes
        .filter((x) => x.id !== id)
        .map((o): MenuItem => ({ label: `Přesunout ${what} do „${o.name || 'Linka'}“ a smazat`, action: () => this.dropLane(id, o.id, undefined, say) })),
      { separator: true, label: '' },
      {
        label: count ? `Smazat linku i s ${plural(count, 'beatem', 'beaty', 'beaty')}` : 'Smazat linku',
        hint: scenes ? 'scény zůstanou bez linky' : undefined,
        danger: true,
        action: () => this.dropLane(id, null, seen, say),
      },
    ];
  }

  // ------------------------------------------------------------------ the lines from other views (D-132)

  /**
   * A change of the story lines from another view (the Nástěnka's legend): one undo step of the Beat Board
   * (`tag`: repeated within 500 ms = one step, typing a name). False = nothing changed / read-only.
   */
  lineEdit(fn: (b: BeatBoardData) => boolean, tag = '', join = false): boolean {
    if (this.readOnly) return false;
    // `join`: part of the step still open (typing a name on and on – the caller checked undoMark()).
    if (!join) this.record(tag);
    if (!fn(this.data)) return false;
    this.changed();
    return true;
  }

  /** The step ↶ undoes now (identity; undefined = none): what another view's „Zpět“ may undo (G4). */
  undoMark(): object | undefined {
    return this.history.top;
  }

  /**
   * „Zpět“ of a step made from another view: undone only while it still is the last step – false = another
   * step came since (nothing undone, never a different change).
   */
  undoStep(mark: object | undefined): boolean {
    if (this.readOnly || !mark || this.history.top !== mark) return false;
    this.undo();
    return true;
  }

  /** A card into a line from another view (the panel of scenes, D-132): the one way, one undo step. */
  putInLine(beatId: string, laneId: string) {
    this.setLane([beatId], laneId);
  }

  /**
   * Where a deleted line's cards and scenes go (null = nothing in it) – the same menu as the Beat Board's. `say` =
   * the caller says a refusal in its own view (said here too, it would be read twice – #598).
   */
  lineDeleteMenu(id: string, say?: (text: string) => void): MenuItem[] | null {
    return this.readOnly || this.data.lanes.length <= 1 ? null : this.laneDeleteItems(id, say);
  }

  /** Deletes a line (nothing in it, or after `lineDeleteMenu`); false = refused (the last line, read-only). */
  deleteLine(id: string, moveTo: string | null = null): boolean {
    const before = this.data.lanes.length;
    this.dropLane(id, moveTo);
    return this.data.lanes.length < before;
  }

  /** The menu of a lane's name on the timeline (right click, the menu key; #195). */
  private laneContextMenu(id: string, x: number, y: number) {
    const l = this.lane(id);
    if (!l) return;
    const ro = this.readOnly;
    const i = this.data.lanes.indexOf(l);
    const del = this.laneDeleteItems(id);
    const seen = this.laneContent(id);
    const items: MenuItem[] = [
      {
        label: 'Upravit linku',
        hint: 'Enter',
        action: () => {
          this.select({ kind: 'lane', id });
          this.focusInspector();
        },
      },
      { label: 'Nová kartička v lince', disabled: ro, action: () => this.addBeatIn(id) },
      this.laneFilter === id
        ? { label: 'Zobrazit všechny linky', action: () => this.setLaneFilter('') }
        : { label: 'Zobrazit jen tuto linku', action: () => this.setLaneFilter(id) },
      // The line on the Nástěnka, its scenes and its cards (#193).
      ...revealMenu({ kind: 'line', id }, ['beats']),
      { separator: true, label: '' },
      { label: 'Posunout výš', disabled: ro || i === 0, action: () => this.moveLane(id, -1) },
      { label: 'Posunout níž', disabled: ro || i === this.data.lanes.length - 1, action: () => this.moveLane(id, 1) },
      { separator: true, label: '' },
      del
        ? { label: 'Smazat linku', danger: true, disabled: ro || this.data.lanes.length <= 1, submenu: del }
        : { label: 'Smazat linku', danger: true, disabled: ro || this.data.lanes.length <= 1, action: () => this.dropLane(id, null, seen) },
    ];
    // The lane's name is redrawn by most of the items: the board keeps the focus then (never the page).
    showContextMenu(x, y, items, { label: `Linka ${l.name || 'Linka'}`, fallbackFocus: this.host });
  }

  /** The menu of a card on the timeline and in the acts (right click, the menu key; #195). */
  private cardContextMenu(id: string, x: number, y: number, fallback: HTMLElement) {
    const b = this.beat(id);
    if (!b) return;
    const sel = this.selectedBeats();
    if (!sel.has(id)) this.select({ kind: 'beat', id }, false);
    const ids = sel.has(id) ? [...sel] : [id];
    const items: MenuItem[] = [];
    if (ids.length === 1) items.push({ label: 'Upravit v inspektoru', action: () => this.focusInspector() });
    items.push(this.laneMenu(ids), ...this.tagMenus(ids));
    if (ids.length === 1 && b.sceneId && this.ctx.scenes.some((s) => s.id === b.sceneId)) {
      items.push({ label: 'Otevřít scénu v editoru', action: () => this.ev.openScene(b.sceneId!) });
    }
    items.push({ separator: true, label: '' });
    items.push({
      label: ids.length > 1 ? `Smazat ${cardsAcc(ids.length)}` : 'Smazat kartičku',
      hint: 'Delete',
      danger: true,
      disabled: this.readOnly,
      action: () => void this.deleteBeatsAsk(ids),
    });
    showContextMenu(x, y, items, { label: b.title || 'Kartička', fallbackFocus: fallback });
  }

  /**
   * Turns the lane filter to one lane ('' = all; the bar's select, the lane's menu, the canvas). A selected
   * card or lane it hides is deselected – keys, „+ Beat“ and the inspector never act on what isn't shown.
   */
  private setLaneFilter(id: string) {
    if (id && !this.lane(id)) id = '';
    this.laneFilter = id;
    if (id) {
      const hidden = (b: string) => this.beat(b)?.laneId !== id;
      for (const b of [...this.multi]) if (hidden(b)) this.multi.delete(b);
      if ((this.sel?.kind === 'beat' && hidden(this.sel.id)) || (this.sel?.kind === 'lane' && this.sel.id !== id)) {
        const rest = [...this.multi].pop();
        this.sel = rest ? { kind: 'beat', id: rest } : null;
      }
    }
    this.render();
    this.phLive.textContent = id ? `Zobrazena jen linka ${this.lane(id)?.name || 'Linka'}.` : 'Zobrazeny všechny linky.';
  }

  /** The filter's options follow the lanes (added, renamed, deleted – also by a collaborator or Zpět). */
  private syncLaneFilter() {
    // A filter for a lane that is gone shows everything (never an empty board without a reason).
    if (this.laneFilter && !this.lane(this.laneFilter)) this.laneFilter = '';
    const f = this.laneFilterEl;
    if (!f) return;
    const sig = JSON.stringify([this.laneFilter, this.data.lanes.map((l) => [l.id, l.name])]);
    if (sig === this.laneFilterSig) return;
    this.laneFilterSig = sig;
    f.replaceChildren(new Option('Všechny linky', ''), ...this.data.lanes.map((l) => new Option(l.name || 'Linka', l.id, false, l.id === this.laneFilter)));
    f.value = this.laneFilter;
  }

  /** „+ Linka“ (the bar, the timeline's last row): the new lane is shown – a filter is turned off. */
  private addLaneUI() {
    if (this.readOnly) return;
    this.record();
    const l = addLane(this.data);
    if (this.laneFilter) this.laneFilter = '';
    this.sel = { kind: 'lane', id: l.id };
    this.changed();
    this.focusInspector();
  }

  private laneInspector(l: StoryLane, close: HTMLElement) {
    const ro = this.readOnly;
    const i = this.data.lanes.indexOf(l);
    const count = this.data.beats.filter((b) => b.laneId === l.id).length;
    // Written to the CURRENT lane with this id (collaborators' changes may replace the objects).
    const live = () => this.lane(l.id);
    const parts: HTMLElement[] = [close, h('h3', '', 'Dějová linka')];
    parts.push(
      this.field(
        'Název',
        this.ofItem(this.textInput(
          l.name,
          (v) => {
            const x = live();
            if (x) x.name = stripInvisible(v);
          },
          () => live()?.name,
          false,
          'bb-title-input',
        ), 'lanes', l, 'name'),
      ),
    );
    const colorRow = h('div', 'bb-row');
    colorRow.append(
      h('span', 'bb-label-text', 'Barva'),
      this.swatches(l.color, LANE_COLORS, (c) => {
        const x = live();
        if (x) x.color = c;
      }),
    );
    parts.push(colorRow);
    parts.push(h('p', 'muted small', `${count} ${count === 1 ? 'beat' : count >= 2 && count <= 4 ? 'beaty' : 'beatů'}. Linkou může být dějová linka, oblouk postavy, herní mechanika nebo větev příběhu.`));
    if (!ro) {
      const actions = h('div', 'bb-actions bb-ins-foot');
      const up = btn('btn small-btn', '▲ Výš');
      up.disabled = i === 0;
      up.addEventListener('click', () => this.moveLane(l.id, -1));
      const down = btn('btn small-btn', '▼ Níž');
      down.disabled = i === this.data.lanes.length - 1;
      down.addEventListener('click', () => this.moveLane(l.id, 1));
      actions.append(up, down);
      if (this.data.lanes.length > 1) {
        const del = btn('btn small-btn danger', 'Smazat linku');
        // With beats it asks where they go (a menu); an empty lane is deleted at once.
        if (count) menuButton(del);
        del.addEventListener('click', () => {
          const items = this.laneDeleteItems(l.id);
          if (!items) return this.dropLane(l.id, null);
          const r = del.getBoundingClientRect();
          showContextMenu(r.left, r.bottom + 4, items, { opener: del });
        });
        actions.append(del);
      }
      parts.push(actions);
    }
    this.insBody.replaceChildren(...parts);
  }
}
