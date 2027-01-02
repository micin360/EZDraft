/**
 * Screenplay editor built on a single contenteditable root whose children are
 * `<div class="el" data-type="…" data-id="…">` elements – one per screenplay element.
 *
 * All structural edits (Enter, Tab, Backspace/Delete at element boundaries, multi-element
 * selections, paste, undo/redo) are handled here through `keydown` + `beforeinput`, so the
 * behaviour is identical in WebView2 (Windows), WKWebView (macOS) and on iPadOS with either a
 * hardware or a software keyboard.
 */
import { shortcutLetter } from './keys';
import { isBackward, keepsCaret, selectRange } from './focusreturn';
import { gonePlace, movedSelection, offsetAfter, type Place } from './keepselection';
import { Block, ElementType, ELEMENT_ORDER, ELEMENT_TYPES, emptyMeta, uid } from './types';
import { imageBox, imageKey, sameImage, type BlockImage } from './scriptimages';
import { SuggestPopup, suggestions } from './autocomplete';
import { parseFountain, toFountain } from './fountain';
import { lineWidth, MORE_TEXT, textLines, type PageRules, type PageSplit, type Pagination } from './paginate';
import { rebaseMarks, rebaseStep, sameBlocks, sameMarks } from './undorebase';
import { dualPairs, dualToggle, dualWidth } from './dual';
import { tint } from './scriptcolors';
import { writeStyle } from './domwrite';
import { cssZoomOf } from './contentzoom';
import { lis } from './lis';
import { smartType, type SmartOptions } from './smarttype';
import { applyEdits, type SpanEdit } from './findreplace';
import { editAllowed, selectionVerdict, type EditKind } from './focusmode';
import type { TextMove, TextPiece } from './anchormove';
import { addMark, clearMarks, covers, diffText, flatMarks, formatAt, groupMarks, insertSpans, joinSpans, noteIds, removeMark, renewNotes, sameSpans, shift, shiftMany, sliceSpans, spansKey, STYLE_KINDS, tidy, wholeRuns, typingFormat, type HlColor, type Pending, type Run, type Span, type StyleKind, type TextMark } from './textmarks';
import { domRuns, edgeText, FN_CLASS, isFmSpan, nextAfter, prevBefore, runNodes, sameRuns, textNodes, topBefore } from './formatdom';
import { alignRuns, htmlRuns, toHtml } from './markcodec';

/** Element predicted by Enter at the end of a non-empty element. */
export const ENTER_NEXT: Record<ElementType, ElementType> = {
  scene: 'action',
  action: 'action',
  character: 'dialogue',
  parenthetical: 'dialogue',
  dialogue: 'action',
  transition: 'scene',
  shot: 'action',
  general: 'general',
  act: 'scene',
  note: 'action',
  image: 'action',
};

/** Enter in an *empty* element changes its type instead (Dialogue → Action → Character …). */
const EMPTY_ENTER: Record<ElementType, ElementType> = {
  action: 'character',
  character: 'action',
  dialogue: 'action',
  parenthetical: 'dialogue',
  scene: 'action',
  transition: 'scene',
  shot: 'action',
  general: 'action',
  act: 'scene',
  note: 'action',
  // Never used: Enter in an image paragraph adds an action under it (#359, D-177).
  image: 'image',
};

/** Tab cycle: Action → Character → Parenthetical → Transition → Action. */
const TAB_NEXT: Record<ElementType, ElementType> = {
  action: 'character',
  character: 'parenthetical',
  parenthetical: 'transition',
  transition: 'action',
  scene: 'action',
  dialogue: 'parenthetical',
  shot: 'action',
  general: 'action',
  act: 'action',
  note: 'action',
  // An image paragraph keeps its type (#359, D-177): Tab does nothing there.
  image: 'image',
};
const TAB_PREV: Record<ElementType, ElementType> = {
  action: 'transition',
  character: 'action',
  parenthetical: 'character',
  transition: 'parenthetical',
  scene: 'action',
  dialogue: 'character',
  shot: 'action',
  general: 'action',
  act: 'action',
  note: 'action',
  image: 'image',
};

const AUTO_SCENE = /^(?:int|ext|int\.\/ext|ext\.\/int|i\/e|gameplay|cinematic)\.$/i;
const SUGGEST_TYPES: ElementType[] = ['scene', 'character', 'transition', 'shot'];
const UNDO_LIMIT = 300;

interface Caret {
  index: number;
  offset: number;
  /** The element's id: the caret goes back into it even when collaborators added elements above (#248). */
  id?: string;
  /** It only stands at this element's start / end: the paragraph it was in is gone (#839, `Lost`). */
  lost?: 'before' | 'after';
}
/**
 * The caret's paragraph was deleted or cut by a collaborator (#839, D-282): the caret stands at the start of `el` (or `after`
 * it: at its end), but what is written there is no part of `el` – it gets a paragraph of its own on that side of it.
 */
interface Lost {
  el: HTMLElement;
  after: boolean;
}
/** The user scrolled less than this long ago: still scrolling. */
const SCROLL_MS = 200;
/** A selection deleted: from `ao` in the element `a` to `bo` in `b`; `at`, `bt` = their texts before it. The end of `b` joined `a`. */
interface Cut {
  a: HTMLElement;
  at: string;
  ao: number;
  b: HTMLElement;
  bt: string;
  bo: number;
  /** One of them is a picture: nothing joined, each keeps its own rest – or is gone (#835). */
  apart?: true;
}
/** The characters `start`–`end` of `from` are now in `to`, from `at` on (#790). */
type MovedPiece = [from: HTMLElement, start: number, end: number, to: HTMLElement, at: number];
export interface StepScripts {
  now: readonly Block[];
  next: readonly Block[];
}
interface Point {
  el: HTMLElement;
  offset: number;
}
/**
 * Data outside the script changed in the same step (#245: the links of a merged scene): undone and redone
 * with the script's text, in one step of Zpět / Znovu.
 */
export interface StepSide {
  /** `on`: the script as it is now and as it will be after the step (#790: a collaborator may have changed it since). */
  undo(on?: StepScripts): void;
  redo(on?: StepScripts): void;
  /** Whether it can be put onto the script as it is now (else the whole step is skipped, #619); none = always. */
  fits?(now: readonly Block[]): boolean;
}

/**
 * A step of Zpět / Znovu: the script it goes back to (`blocks`) and the script right after the step
 * (`after`; null = still the script now – nothing else happened since). Undo / redo puts back only the
 * difference between the two onto the script as it is then (#248, D-140, `undorebase.ts`).
 */
interface Snapshot {
  blocks: Block[];
  after: Block[] | null;
  caret: Caret | null;
  side?: StepSide;
  /** The formatting of `blocks` / of `after` (#353, D-175). */
  marks: Marks;
  afterMarks?: Marks | null;
}
/** Formatting of the script's elements by id (#353, D-175). */
type Marks = Map<string, Span[]>;
const copyMarks = (m: ReadonlyMap<string, readonly Span[]>): Marks => new Map([...m].filter(([, v]) => v.length).map(([k, v]) => [k, v.map((x) => ({ ...x }))]));

/** What the format bar shows (#353): the kinds of the selection (or of the next typed text) and its highlight. */
export interface FormatState {
  on: Record<StyleKind, boolean>;
  highlight: HlColor | null;
  /** Something is selected (else the bar's choices apply to the next typed text). */
  range: boolean;
}

export interface EditorEvents {
  change(): void;
  caret(type: ElementType, index: number): void;
  /** The caret's paragraph is another one in order: some came or went above it (#729). The refresh after the change shows the rest. */
  caretPlace?(index: number): void;
  /** Zpět / Znovu skipped a step: a collaborator changed the same place meanwhile (#248). */
  skipped?(): void;
  /**
   * Zpět found nothing to undo in the script (#520): the app may say where the last change is undone
   * (a source deleted in Rešerše with its citations is a step of Rešerše's history – D-149).
   */
  nothingToUndo?(): void;
  /** Smart typing now (#299): capitals and typographic quotes while typing; null / absent = off. */
  smartTyping?(): SmartOptions | null;
  /** The format at the caret / selection may have changed (#353): the format bar shows it again. */
  format?(): void;
  /** The colour Ctrl/⌘+Shift+A highlights with (#353; the last used one). */
  highlightColor?(): HlColor;
  /**
   * „Jen piš dál“ ended by itself (#343): the selection was put into the hidden text ('nav'), a panel changed
   * the locked text ('edit'), or a project was loaded ('load').
   */
  lockEnded?(why: 'nav' | 'edit' | 'load'): void;
  /** The URL to draw an image paragraph's picture from (#359, D-177); null / absent = not available (a placeholder). */
  imageUrl?(src: string): string | null;
  /** Character names known besides the script (the Bible's characters and their aliases, #518) – suggested in a cue. */
  knownNames?(): readonly string[];
  /**
   * A new step of Zpět / Znovu is about to start (#519): what the app derives from the edits so far (the locked
   * pages' anchors) is taken now, so it joins the step it belongs to – not the next one.
   */
  beforeStep?(): void;
  /**
   * The edit being made moved text to another element (#790): what is on it (notes, citations, breakdown marks) goes with it
   * now; the side of the edit's step takes it back. null = nothing is there.
   */
  textMoved?(move: TextMove): StepSide | null;
  /** Paragraphs are about to be cut whole (#804), its step recorded: what the app keeps of them until they are pasted back. */
  cutOut?(paras: readonly { id: string; text: string }[]): CutTies;
  /** Whether anything outside the script points to the paragraph (#804): a paste then leaves it there, though empty. */
  pointedTo?(id: string): boolean;
}

/** What the app keeps of paragraphs cut whole (#804). */
export interface CutTies {
  /** Whether the id may be given back (it is not used elsewhere, e.g. in the stash). */
  free(id: string): boolean;
  /** Zpět / Znovu of the cut. */
  cut: StepSide;
  /** The paragraphs pasted back: `redo` is run with the paste too. */
  back(ids: ReadonlySet<string>): StepSide;
  /** The paragraph `from` goes from its place, `to` stands there now: a locked page (#345) begins with it. `over`: even if one began with `to` elsewhere. */
  place(from: string, to: string, over?: boolean): void;
  /** The paragraphs `back` are above the paragraph `under`: when it is the one their page was given to, the page is theirs again. */
  home(under: string, back: ReadonlySet<string>): void;
}
/** What was cut last here (#804): pasted into the same script it is moved – its whole paragraphs have their ids again. */
interface CutText {
  /** The clipboard's text: another one there (or `live` off: pasted already, the cut taken back) = nothing of this. */
  text: string;
  live: boolean;
  parts: { block: Block; spans: Span[]; whole: boolean; prev?: string }[];
  /** The paragraph the cut left empty. */
  left: string | null;
  /** Whole lines: selected up to the start of the next paragraph. */
  lines: boolean;
  ties: CutTies | null;
}

const textOf = (el: Element): string => el.textContent ?? '';
/**
 * A page break inside an element (#298): a non-editable mark without text (so the element's text and
 * every offset stay as they are) drawing the end of the page, „(MORE)“, the gap, the page number and the
 * repeated cue „(CONT'D)“ (paper.css).
 */
const SPLIT_CLASS = 'pg-split';

/** What a paragraph is on the page. */
type Held = Pick<Block, 'id' | 'type' | 'text'> & {
  /** Nothing of formatting is drawn in it (`paintFormat` looked). */
  bare?: true;
};

/** What an element keeps beside its text: a scene's synopsis and colour, a cue's dual dialogue mark (#350). */
interface BlockMeta {
  synopsis?: string;
  color?: string;
  dual?: 1;
  /** An image paragraph's picture (#359, D-177). */
  img?: BlockImage;
}
/** Whether an element's meta holds anything. */
const hasMeta = (m: BlockMeta): boolean => !!(m.synopsis || m.color || m.dual || m.img);
/** The meta a block brings; none = null. */
function metaOfBlock(b: Block): BlockMeta | null {
  const m: BlockMeta = {};
  if (b.synopsis) m.synopsis = b.synopsis;
  if (b.color) m.color = b.color;
  if (b.dual === 1) m.dual = 1;
  if (b.img && b.type === 'image') m.img = b.img;
  return hasMeta(m) ? m : null;
}
const isSplitMark = (n: Node | null | undefined): n is HTMLElement => !!n && n.nodeType === Node.ELEMENT_NODE && (n as HTMLElement).classList.contains(SPLIT_CLASS);
/** The place of a scrolled box on the screen without its scrollbars. */
const insideOf = (view: Element) => {
  const r = view.getBoundingClientRect();
  const [top, left] = [r.top + view.clientTop, r.left + view.clientLeft];
  return { top, left, bottom: top + view.clientHeight, right: left + view.clientWidth };
};
/** The text offset of a page break's mark in an element. */
const offsetIn = (el: HTMLElement, m: Node): number => {
  const r = document.createRange();
  r.setStart(el, 0);
  r.setEndBefore(m);
  return r.toString().length;
};
/** A node of a paragraph the editor puts there itself: text, a line break, a page break's mark, a span of formatted text. */
const isOwn = (n: Node): boolean => n.nodeType === Node.TEXT_NODE || n.nodeName === 'BR' || isSplitMark(n) || (isFmSpan(n) && Array.from(n.childNodes).every((x) => x.nodeType === Node.TEXT_NODE));
const isEmptyParen = (t: string) => /^\(\s*\)$/.test(t.trim());

/** A range kept for a menu, with the nodes its ends were put in (others now: its text was drawn again). */
interface KeptRange {
  range: Range;
  from: Node;
  to: Node;
  backward: boolean;
}

/** Spans without footnotes (a working note never has one – #359). */
const withoutNotes = (spans: readonly Span[]): Span[] => spans.filter((m) => m.k !== 'footnote');

export class ScriptEditor {
  private meta = new Map<string, BlockMeta>();
  /** The scene whose synopsis the current typing burst is in (null = script text or none). */
  private burstMeta: string | null = null;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private burst = false;
  /** An input method is composing text (the marks of page breaks wait – #298). */
  private composing = false;
  private burstTimer = 0;
  private lastCaret: Caret | null = null;
  private lost: Lost | null = null;
  /** The own paragraph an input method started in (`lost` before it) and its step: gone again when nothing is composed. */
  private composedIn: { el: HTMLElement; lost: Lost; step: Snapshot | null } | null = null;
  /** When the view last scrolled, other than to hold its place (`heldTop`); a finger is on it. */
  private scrolledAt = -Infinity;
  private touching: Node | null = null;
  private heldTop = NaN;
  private popup: SuggestPopup;
  /** Formatting by element (#353, D-175) and the text of each element it fits (moved with later edits – `fit`). */
  private fm: Marks = new Map();
  private fmText = new Map<string, string>();
  /** A format switched with no selection (Ctrl+B at the caret): for the text typed there next. */
  private pending: { id: string; offset: number; text: string; p: Pending } | null = null;
  /**
   * What the page of the script changed in since it was last looked through (#708): the elements touched
   * (`touched`), or one came, went or got another id (`all`). A key in a long script then checks its own
   * element only. `look()` takes in what is waiting, so nothing is ever read from an older state.
   */
  private watch: MutationObserver;
  private listed: HTMLElement[] | null = null;
  private ids: Set<string> | null = null;
  private byId: Map<string, HTMLElement> | null = null;
  private touched = new Set<HTMLElement>();
  /** What a paragraph holds, read from the page once until it changes there (#715); see `held`. */
  private kept = new WeakMap<HTMLElement, Held>();
  private all = true;
  private cutText: CutText | null = null;
  /** Spans of formatted text were drawn (else an element without formatting needs no look). */
  private drawn = false;

  constructor(readonly root: HTMLElement, private ev: EditorEvents) {
    this.popup = new SuggestPopup((target, value) => this.acceptSuggestion(target, value));
    this.watch = new MutationObserver((r) => this.note(r));
    this.watch.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-id', 'data-type'] });
    root.addEventListener('keydown', (e) => this.onKeyDown(e));
    root.addEventListener('beforeinput', (e) => this.onBeforeInput(e));
    root.addEventListener('input', () => this.onInput());
    root.addEventListener('paste', (e) => this.onPaste(e));
    root.addEventListener('copy', (e) => this.onCopy(e, false));
    root.addEventListener('cut', (e) => this.onCopy(e, true));
    root.addEventListener('dragstart', (e) => e.preventDefault());
    root.addEventListener('drop', (e) => e.preventDefault());
    root.addEventListener('blur', () => this.popup.hide());
    root.addEventListener('compositionstart', () => {
      this.composing = true;
      // „Jen piš dál“ (#343): composed text can't be refused – a selection reaching the locked text shrinks first.
      if (this.lockFrom !== null && !this.mayEdit('insert')) this.collapseToWritable();
      // (… nor put elsewhere later: its paragraph is there before the first letter, #839.)
      const lost = this.lostHere();
      if (!lost) return;
      const top = this.undoStack[this.undoStack.length - 1];
      this.typingRecord();
      const step = this.undoStack[this.undoStack.length - 1];
      const el = this.ownPlace();
      if (el) this.composedIn = { el, lost, step: step === top ? null : step };
    });
    root.addEventListener('compositionend', () => {
      this.composing = false;
      this.dropComposed();
      // The marks of page breaks waited for the input method: the next refresh draws them.
      this.changed();
    });
    root.addEventListener('blur', () => {
      this.composing = false;
      this.heldKey = null;
    });
    root.addEventListener('focus', () => this.turnBack());
    root.addEventListener('keyup', () => (this.heldKey = null));
    document.addEventListener('selectionchange', () => this.onSelectionChange());
    // A click right where the caret stands chooses that paragraph (#839).
    root.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.lost = null;
    });
    const scrolls = (e: Event) => {
      const view = this.root.closest('.scroll');
      if (!view || !(e.target instanceof Node)) return;
      if (e.type === 'scroll' ? e.target === view && view.scrollTop !== this.heldTop : view.contains(e.target)) this.scrolledAt = performance.now();
      if (e.type.startsWith('touch')) this.touching = (e as TouchEvent).touches?.length && view.contains(e.target) ? e.target : null;
    };
    for (const type of ['scroll', 'wheel', 'touchstart', 'touchend', 'touchcancel']) document.addEventListener(type, scrolls, { capture: true, passive: true });
    // The script written in when a menu was opened (#763): its selection back, also when a collaborator's change drew it again.
    let kept: Range | null = null;
    let last: Caret | null = null;
    keepsCaret(root, {
      seen: () => {
        kept = this.keepRange();
        last = this.lastCaret;
        return kept;
      },
      back: (range) => {
        // The nodes replaced meanwhile: the range is only near them.
        const k = this.ranges.find((x) => x.range === (range ?? kept));
        if (k && root.contains(k.from) && k.range.startContainer === k.from && k.range.endContainer === k.to) return void this.restoreSelection(k.range);
        // (The focus alone has put the caret at the start – maybe already noted as the last one.)
        const index = last?.id ? this.els().findIndex((e) => e.dataset.id === last!.id) : -1;
        if (last && index >= 0) this.lastCaret = { ...last, index };
        this.restoreCaret();
      },
    });
  }

  // ------------------------------------------------------------------ public API

  load(blocks: Block[], marks?: readonly TextMark[]) {
    this.meta.clear();
    this.ranges = [];
    for (const b of blocks) {
      const m = metaOfBlock(b);
      if (m) this.meta.set(b.id, m);
    }
    this.setAllMarks(blocks, groupMarks(marks));
    this.render(blocks);
    this.cutText = null;
    this.undoStack = [];
    this.redoStack = [];
    this.endBurst();
    this.popup.hide();
    this.lastCaret = this.lost = null;
    if (this.lockFrom !== null) {
      this.lockTo(false);
      this.ev.lockEnded?.('load');
    }
  }

  getBlocks(): Block[] {
    return this.els().map((el) => this.blockFrom(el));
  }
  /** One paragraph as `getBlocks` gives it. */
  getBlock(id: string): Block | undefined {
    const el = this.blockEl(id);
    return el ? this.blockFrom(el) : undefined;
  }
  private blockFrom(el: HTMLElement): Block {
    const { id, type, text } = this.held(el);
    const b: Block = { id, type, text };
    const m = this.meta.get(id);
    if (m?.synopsis) b.synopsis = m.synopsis;
    if (m?.color) b.color = m.color;
    if (m?.img && b.type === 'image') b.img = m.img;
    if (m?.dual === 1) {
      if (b.type === 'character') b.dual = 1;
      // No cue any more (Enter in an empty cue, Backspace, a collaborator – D-170): the mark goes, never
      // to come back when it is a cue again.
      else {
        delete m.dual;
        if (!hasMeta(m)) this.meta.delete(id);
      }
    }
    return b;
  }

  /**
   * Replaces the whole document (e.g. after reordering scenes) as one undoable step. `exactMeta`: every
   * block's synopsis / colour become exactly the given ones – emptied ones too – inside the same step
   * (#193: the conflict panel; Zpět gives them back with the text). `side`: other data changed in the same
   * step (#245) – Zpět / Znovu undo / redo it with the text. `move`: the text it moves to other elements (#790).
   * `made`: what else belongs to the step, done once the script is in place (#835: the stash's revision marks).
   */
  replaceBlocks(blocks: Block[], focusId?: string, exactMeta = false, side?: StepSide, marks?: readonly TextMark[], move?: TextMove, made?: () => StepSide | null) {
    // „Jen piš dál“ (#343): a panel's change of the locked text (a scene deleted or moved, a fix) ends the lock.
    const lb = this.lockIndex();
    if (lb > 0) {
      const els = this.els();
      const same = els.slice(0, lb).every((el, i) => blocks[i]?.id === el.dataset.id && blocks[i].text === textOf(el) && blocks[i].type === this.typeOf(el));
      if (!same) {
        this.setWriteLock(false);
        this.ev.lockEnded?.('edit');
      }
    }
    this.record();
    if (side) this.undoStack[this.undoStack.length - 1].side = side;
    if (exactMeta) {
      // Exactly: a block no longer there keeps no meta either (Zpět restores it from the step).
      const ids = new Set(blocks.map((b) => b.id));
      for (const id of [...this.meta.keys()]) if (!ids.has(id)) this.meta.delete(id);
      for (const b of blocks) {
        const m = metaOfBlock(b);
        if (m) this.meta.set(b.id, m);
        else this.meta.delete(b.id);
      }
    }
    // New blocks may bring their synopsis / colour (e.g. a scene created from a Beat Board beat); the dual
    // dialogue mark (#350) is always exactly the given one.
    else
      for (const b of blocks) {
        const m: BlockMeta = { ...this.meta.get(b.id), ...(b.synopsis ? { synopsis: b.synopsis } : {}), ...(b.color ? { color: b.color } : {}), ...(b.img && b.type === 'image' ? { img: b.img } : {}) };
        if (b.dual === 1) m.dual = 1;
        else delete m.dual;
        if (hasMeta(m)) this.meta.set(b.id, m);
        else this.meta.delete(b.id);
      }
    // The formatting (#353): exactly the given one, else each element's own, moved with its new text.
    if (marks) this.setAllMarks(blocks, groupMarks(marks));
    const keep = this.holdSelections();
    this.redraw(blocks);
    keep(!!focusId);
    if (focusId) this.focusBlock(focusId);
    this.followCaret();
    if (move) this.textMoved(move);
    const more = made?.();
    if (more) this.addSide(more);
    this.changed();
  }

  /**
   * One element's type and text replaced as one step of Zpět / Znovu (#346: an alternate taken into the
   * script), with other data changed in the same step (`side`); the caret goes to its end. `fm`: the version's
   * own formatting and footnotes (#359). False = no such element.
   */
  setBlock(id: string, type: ElementType, text: string, side?: StepSide, fm?: readonly Span[]): boolean {
    const el = this.blockEl(id);
    if (!el) return false;
    this.record();
    if (side) this.undoStack[this.undoStack.length - 1].side = side;
    el.dataset.type = type;
    this.setText(el, text);
    // Another version of the paragraph (#346): its own formatting (#359), never the old one's (#353).
    const spans = tidy(fm ?? [], text.length);
    this.setFm(id, spans, text);
    if (this.pending?.id === id) this.pending = null;
    this.focusEl(el, text.length);
    this.changed();
    return true;
  }

  /**
   * Najít a nahradit (#340, D-166): spans of elements' text and of synopses replaced in one step of Zpět /
   * Znovu (D-140), the way typing changes them (no smart typing). A span that no longer says what it
   * expects (the script changed since the search) is left as it is. `caret`: where Zpět puts the caret.
   * The focus stays where it is (the find bar). Returns how many spans were replaced (0 = no step).
   *
   * Applied in passes – at most one span of each element per pass, from its end – each followed by the
   * change event and `pass`: whoever compares an element's text before and after (the shared document,
   * the revision marks) sees one changed place, never the whole stretch between two replaced words.
   */
  replaceSpans(edits: readonly SpanEdit[], caret?: { blockId: string; offset: number }, pass?: () => void): number {
    if (this.root.contentEditable === 'false') return 0; // read-only
    // Per element and field, the last span first (earlier offsets stay valid); overlapping ones dropped.
    const groups = new Map<string, SpanEdit[]>();
    for (const e of edits) {
      const k = `${e.field}:${e.blockId}`;
      const list = groups.get(k);
      if (list) list.push(e);
      else groups.set(k, [e]);
    }
    const valueOf = (e: SpanEdit): string | null => {
      if (e.field === 'synopsis') return this.blockEl(e.blockId) ? (this.meta.get(e.blockId)?.synopsis ?? '') : null;
      const el = this.blockEl(e.blockId);
      return el ? textOf(el) : null;
    };
    const queues: SpanEdit[][] = [];
    for (const list of groups.values()) {
      const now = valueOf(list[0]);
      if (now === null) continue;
      const q: SpanEdit[] = [];
      let limit = Infinity;
      for (const e of [...list].sort((x, y) => y.start - x.start)) {
        if (e.end > limit || e.start > e.end || applyEdits(now, [e]).applied !== 1) continue;
        q.push(e);
        limit = e.start;
      }
      if (q.length) queues.push(q);
    }
    if (!queues.length) return 0;
    // „Jen piš dál“ (#343, D-167): replacing in the locked text above the writing ends the lock (said), as a
    // panel's change of it does; a synopsis is not the locked text.
    const lb = this.lockIndex();
    if (lb > 0) {
      const order = this.blockOrder();
      if (queues.some((q) => q.some((e) => e.field === 'text' && (order.get(e.blockId) ?? lb) < lb))) {
        this.setWriteLock(false);
        this.ev.lockEnded?.('edit');
      }
    }
    this.record();
    const at = caret ? this.blockEl(caret.blockId) : null;
    if (caret && at) this.undoStack[this.undoStack.length - 1].caret = { id: caret.blockId, index: this.els().indexOf(at), offset: caret.offset };
    let applied = 0;
    for (let i = 0; queues.some((q) => i < q.length); i++) {
      for (const q of queues) {
        const e = q[i];
        if (!e) continue;
        const r = applyEdits(valueOf(e) ?? '', [e]);
        if (!r.applied) continue;
        applied++;
        if (e.field === 'synopsis') this.setMeta(e.blockId, { synopsis: r.text });
        else {
          const el = this.blockEl(e.blockId);
          if (el) this.setText(el, r.text);
        }
      }
      this.changed();
      pass?.();
    }
    this.popup.hide();
    return applied;
  }

  /**
   * Replaces a span of one element's text as one undoable step (the spelling panel, #303) – only when the
   * span still holds `expect` (false = the text changed meanwhile, nothing done).
   */
  replaceText(blockId: string, start: number, end: number, expect: string, text: string): boolean {
    const el = this.blockEl(blockId);
    if (!el) return false;
    const t = textOf(el);
    if (start < 0 || end > t.length || t.slice(start, end) !== expect) return false;
    // „Jen piš dál“ (#343): a fix of the locked text from the spelling panel ends the lock, as a panel's change.
    if (this.lockFrom !== null && this.els().indexOf(el) < this.lockIndex()) {
      this.setWriteLock(false);
      this.ev.lockEnded?.('edit');
    }
    this.record();
    this.setText(el, t.slice(0, start) + text + t.slice(end));
    // Replaced from the script itself (its right-click menu): the caret after the new word.
    if (document.activeElement === this.root) this.setCaret(el, start + text.length);
    this.popup.hide();
    this.changed();
    return true;
  }

  /**
   * A scene's synopsis / plot-line colour (kept beside the text). `history` = whether Zpět can undo it
   * (#193): 'step' one step (a colour), 'typing' grouped like keystrokes (a synopsis being typed),
   * 'none' not recorded (default – e.g. part of a change recorded elsewhere).
   */
  setMeta(id: string, patch: { synopsis?: string; color?: string }, history: 'step' | 'typing' | 'none' = 'none') {
    if (history === 'step') this.record();
    else if (history === 'typing') this.typingRecord(id);
    const m = { ...this.meta.get(id), ...patch };
    if (!m.color) delete m.color;
    this.meta.set(id, m);
  }

  /**
   * What „Udělat / Zrušit dvojitý“ (#350, D-170) would do at the caret or the selection now: 'make', 'break'
   * or null (not possible here – dual.ts dualToggle).
   */
  dualAction(): 'make' | 'break' | null {
    const t = this.dualTarget();
    return t ? (t.make ? 'make' : 'break') : null;
  }

  /** „Udělat / Zrušit dvojitý“ (#350, D-170): one step of Zpět / Znovu. False = not possible here. */
  toggleDual(): boolean {
    if (this.root.contentEditable === 'false') return false;
    const t = this.dualTarget();
    if (!t) return false;
    const el = this.els()[t.cue];
    if (!el.dataset.id) el.dataset.id = uid();
    const id = el.dataset.id;
    this.record();
    const m: BlockMeta = { ...this.meta.get(id) };
    if (t.make) m.dual = 1;
    else delete m.dual;
    if (hasMeta(m)) this.meta.set(id, m);
    else this.meta.delete(id);
    this.changed();
    return true;
  }

  /** The elements of the selection (or the last caret's), as dualToggle takes them. */
  private dualTarget(): { cue: number; make: boolean } | null {
    const els = this.els();
    let a: number;
    let b: number;
    const sel = window.getSelection();
    const r = sel && sel.rangeCount && this.root.contains(sel.anchorNode) ? sel.getRangeAt(0) : null;
    if (r) {
      const pa = this.pointFor(r.startContainer, r.startOffset);
      const pb = this.pointFor(r.endContainer, r.endOffset);
      if (!pa || !pb) return null;
      a = els.indexOf(pa.el);
      b = els.indexOf(pb.el);
      // A selection ending at the very start of an element (a triple click) doesn't take that element.
      if (b > a && pb.offset === 0) b--;
    } else if (this.lastCaret && els.length) a = b = Math.min(this.lastCaret.index, els.length - 1);
    else return null;
    if (a < 0 || b < 0) return null;
    // Pairs are made of speeches one right after the other: only their row around the selection is read (#708).
    const speech = (i: number) => ['character', 'parenthetical', 'dialogue', 'note'].includes(this.typeOf(els[i]));
    let from = Math.min(a, b);
    let to = Math.max(a, b);
    while (from > 0 && speech(from - 1)) from--;
    while (to < els.length - 1 && speech(to + 1)) to++;
    const list = els.slice(from, to + 1).map((el) => ({ type: this.typeOf(el), dual: this.meta.get(el.dataset.id ?? '')?.dual }));
    const t = dualToggle(list, a - from, b - from);
    return t && { ...t, cue: t.cue + from };
  }

  // ------------------------------------------------------------------ image paragraphs (#359, D-177)

  /** The image paragraph at the caret (or the last caret), or null. */
  imageAtCaret(): { id: string; img?: BlockImage } | null {
    const c = this.getCaret();
    const el = c?.el ?? (this.lastCaret ? this.els()[Math.min(this.lastCaret.index, this.els().length - 1)] : null);
    if (!el || this.typeOf(el) !== 'image') return null;
    if (!el.dataset.id) el.dataset.id = uid();
    return { id: el.dataset.id, img: this.meta.get(el.dataset.id)?.img };
  }

  /** The id of the paragraph with the caret (else the last caret's), for what is put there after a dialog (#575). */
  caretParagraph(): string | undefined {
    const el = this.getCaret()?.el ?? (this.lastCaret ? this.els()[Math.min(this.lastCaret.index, this.els().length - 1)] : undefined);
    if (el && !el.dataset.id) el.dataset.id = uid();
    return el?.dataset.id;
  }

  /**
   * Image paragraphs inserted as one step of Zpět / Znovu (#359, D-177): under the element `afterId` (none =
   * the caret's, else the last caret's, else at the end), in the given order; an empty action or general
   * element there becomes the first of them (its id stays – nothing points at an empty line). The caret goes
   * to the last one's caption. False = not possible (read-only, the locked part of „Jen piš dál“).
   */
  insertImages(list: readonly BlockImage[], afterId?: string | null): boolean {
    if (this.root.contentEditable === 'false' || !list.length) return false;
    const els = this.els();
    let at: HTMLElement | null = afterId ? this.blockEl(afterId) : null;
    // The element it was dropped on is gone meanwhile (a collaborator deleted it): nothing lands elsewhere.
    if (afterId && !at) return false;
    if (!at && afterId === undefined) at = this.getCaret()?.el ?? (this.lastCaret ? (els[Math.min(this.lastCaret.index, els.length - 1)] ?? null) : null);
    at ??= els[els.length - 1] ?? null;
    const lb = this.lockIndex();
    if (at && lb >= 0 && els.indexOf(at) < lb) return false;
    this.record();
    // The caret only stands at it, its paragraph is gone (#839): the picture goes to that place, as what is written does.
    const lost = this.lost?.el === at ? this.lost : null;
    const reuse = !!at && !lost && (this.typeOf(at) === 'action' || this.typeOf(at) === 'general') && textOf(at).trim() === '';
    let last: HTMLElement | null = at;
    list.forEach((img, i) => {
      let el: HTMLElement;
      if (i === 0 && reuse && at) {
        el = at;
        el.dataset.type = 'image';
        this.setText(el, '');
        if (!el.dataset.id) el.dataset.id = uid();
      } else {
        el = this.makeEl('image', '');
        if (i === 0 && lost && !lost.after) {
          lost.el.before(el);
          if (this.lockFrom !== null && this.lockFrom === lost.el.dataset.id) this.lockFrom = el.dataset.id!;
        } else if (last) last.after(el);
        else this.root.append(el);
      }
      this.meta.set(el.dataset.id!, { ...this.meta.get(el.dataset.id!), img });
      this.paintEl(el);
      this.paintImage(el);
      last = el;
    });
    if (last) this.focusEl(last, 0);
    this.afterEdit();
    return true;
  }

  /** An image paragraph's picture replaced or its width changed, as one step of Zpět / Znovu. False = no change. */
  setImage(id: string, img: BlockImage): boolean {
    const el = this.blockEl(id);
    if (!el || this.typeOf(el) !== 'image' || this.root.contentEditable === 'false' || this.locked(el)) return false;
    const m = this.meta.get(id);
    if (sameImage(m?.img, img)) return false;
    this.record();
    this.meta.set(id, { ...m, img });
    this.paintImage(el);
    this.changed();
    return true;
  }

  /** An image paragraph removed (with its caption) as one step of Zpět / Znovu; the caret goes to the paragraph before it. */
  removeImage(id: string): boolean {
    const el = this.blockEl(id);
    if (!el || this.typeOf(el) !== 'image' || this.root.contentEditable === 'false' || this.locked(el)) return false;
    this.record();
    const prev = el.previousElementSibling as HTMLElement | null;
    const next = el.nextElementSibling as HTMLElement | null;
    el.remove();
    if (prev) this.focusEl(prev, textOf(prev).length);
    else if (next) this.focusEl(next, 0);
    else {
      const blank = this.makeEl('action', '');
      this.root.append(blank);
      this.focusEl(blank, 0);
    }
    this.afterEdit();
    return true;
  }

  /** An element in the locked part of „Jen piš dál“ (everything before the writable end). */
  private locked(el: HTMLElement): boolean {
    const lb = this.lockIndex();
    return lb >= 0 && this.els().indexOf(el) < lb;
  }

  /** Draws the pictures again (a picture arrived from a collaborator, the project's pictures changed). */
  refreshImages() {
    for (const el of this.els()) if (el.dataset.type === 'image' || el.dataset.img !== undefined) this.paintImage(el);
  }

  /**
   * An image paragraph's picture (#359, D-177): drawn by the CSS of the element (paper.css) in its box –
   * `--img-w` inches wide, `--img-lines` lines tall, the picture `--img` centred in it (its proportions kept);
   * no node of its own, so the caption is the element's only text and every offset stays as it is.
   */
  private paintImage(el: HTMLElement) {
    const id = el.dataset.id ?? '';
    if (el.dataset.type !== 'image') {
      if (el.dataset.img !== undefined) {
        delete el.dataset.img;
        delete el.dataset.imgMissing;
        for (const v of ['--img', '--img-w', '--img-lines']) el.style.removeProperty(v);
      }
      return;
    }
    const img = this.meta.get(id)?.img;
    const url = img ? (this.ev.imageUrl?.(img.src) ?? null) : null;
    const key = `${imageKey(img)}#${url ?? ''}`;
    if (el.dataset.img === key) return;
    el.dataset.img = key;
    const box = imageBox(img);
    el.style.setProperty('--img-w', `${box.width}in`);
    el.style.setProperty('--img-lines', String(box.lines));
    if (url) {
      el.style.setProperty('--img', `url("${url.replace(/["\\\n]/g, '')}")`);
      delete el.dataset.imgMissing;
    } else {
      el.style.removeProperty('--img');
      el.dataset.imgMissing = '';
    }
  }

  /** A plot line is gone (deleted): no undo / redo step gives it back to a scene (#195). */
  forgetColor(lineId: string) {
    for (const s of [...this.undoStack, ...this.redoStack]) for (const list of [s.blocks, s.after ?? []]) for (const b of list) if (b.color === lineId) delete b.color;
    for (const { block: b } of this.cutText?.parts ?? []) if (b.color === lineId) delete b.color;
  }

  setTypeAtCaret(type: ElementType) {
    let c = this.getCaret();
    if (!c && this.lastCaret) {
      const el = this.els()[Math.min(this.lastCaret.index, this.els().length - 1)];
      if (el) {
        const { lost } = this;
        this.focusEl(el, Math.min(this.lastCaret.offset, textOf(el).length));
        this.lost = lost;
        c = this.getCaret();
      }
    }
    if (!c || !this.mayEdit('other')) return;
    if ((this.typeOf(c.el) === 'image' && !this.lostHere()) || type === 'image') return; // #359, D-177: no empty step
    this.record();
    this.applyType(this.ownPlace() ?? c.el, type);
    this.afterEdit();
  }

  focusBlock(id: string, scroll = true) {
    const el = this.root.querySelector<HTMLElement>(`.el[data-id="${CSS.escape(id)}"]`);
    if (!el) return;
    this.focusEl(el, 0, false);
    if (scroll) this.toCentre(el);
  }

  /** Focuses a block, puts the caret at its end and scrolls it into view (e.g. after reordering scenes). */
  focusBlockEnd(id: string) {
    const el = this.blockEl(id);
    if (!el) return;
    this.focusEl(el, textOf(el).length, false);
    this.toCentre(el);
  }

  private toCentre(el: HTMLElement) {
    this.scrolledAt = performance.now();
    this.redrawn = this.pasted = false; // (the pages drawn next must not stop it halfway)
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  focusStart() {
    const first = this.els()[0];
    if (first) this.focusEl(first, textOf(first).length);
  }

  /**
   * Back to the script (issue #83): the caret returns to where it last was, without scrolling;
   * true when it did (false = no earlier caret or nothing to focus – the caller decides).
   */
  restoreCaret(): boolean {
    if (!this.lastCaret) return false;
    const els = this.els();
    const el = els[Math.min(this.lastCaret.index, els.length - 1)];
    if (!el) return false;
    const { lost } = this;
    this.focusEl(el, Math.min(this.lastCaret.offset, textOf(el).length), false);
    this.lost = lost;
    return true;
  }

  /**
   * Writing goes on at a place a panel was at (#746): the focus and the caret there, without scrolling. With „Jen piš
   * dál“ (#343) on, a place in another element than the one written in would end or move the lock – the caret goes
   * back to where it was. False = the script takes no writing (read-only, not on screen), nothing changed.
   */
  writeAt(blockId: string, offset: number): boolean {
    if (this.root.contentEditable === 'false') return false;
    const el = this.blockEl(blockId);
    if (!el || (this.lockFrom !== null && this.els().indexOf(el) !== this.lockIndex())) return this.restoreCaret() && document.activeElement === this.root;
    this.focusEl(el, Math.min(offset, textOf(el).length), false);
    // The browser tells of the caret's move later, maybe after the first letters: they are one step of Zpět with the rest.
    this.onSelectionChange();
    return document.activeElement === this.root;
  }

  /** The selection to come back to (`restoreSelection`) after a menu or a panel: it follows a collaborator's changes meanwhile (#823). */
  keepRange(): Range | null {
    const sel = window.getSelection();
    const r = sel?.rangeCount ? sel.getRangeAt(0) : null;
    if (!r || !this.root.contains(r.startContainer) || !this.root.contains(r.endContainer)) return null;
    const range = r.cloneRange();
    // (Nobody says when a menu is done with it: the last few, one may be open over another.)
    this.ranges = [...this.ranges.slice(-7), { range, from: r.startContainer, to: r.endContainer, backward: this.isBack(sel!) }];
    return range;
  }
  private ranges: KeptRange[] = [];

  /**
   * Back to a saved selection (the script's context menu closed by Esc / „Kopírovat“, D-099): the
   * focus and exactly that range; if the text under it was re-rendered meanwhile, only the last
   * caret. Focus first – focusing may move the caret.
   */
  restoreSelection(r: Range, backward = this.ranges.find((x) => x.range === r)?.backward ?? false): boolean {
    // Inside a block: a range whose blocks were removed collapses onto the root itself.
    const inside = (n: Node) => n !== this.root && n.isConnected && this.root.contains(n);
    if (!inside(r.startContainer) || !inside(r.endContainer)) return this.restoreCaret();
    if (document.activeElement !== this.root) this.root.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (!sel) return false;
    selectRange(sel, r, backward);
    return true;
  }

  undo() {
    if (this.root.contentEditable === 'false') return; // read-only (viewer, another window edits it)
    this.endBurst();
    const s = this.undoStack.pop();
    if (!s) {
      this.ev.nothingToUndo?.();
      return;
    }
    this.historyTo(-1);
    const r = this.rebase(s);
    if (!r) return;
    this.redoStack.push({ ...r.now, side: s.side });
    this.historyMoves++;
    // The other data first: the change event after the text sees both as they were.
    s.side?.undo({ now: r.now.blocks, next: r.blocks });
    this.replay(() => this.restore({ blocks: r.blocks, marks: r.marks, after: null, caret: s.caret }, s.blocks));
  }

  redo() {
    if (this.root.contentEditable === 'false') return;
    this.endBurst();
    const s = this.redoStack.pop();
    if (!s) return;
    this.historyTo(1);
    const r = this.rebase(s);
    if (!r) return;
    this.undoStack.push({ ...r.now, side: s.side });
    this.historyMoves++;
    s.side?.redo({ now: r.now.blocks, next: r.blocks });
    this.replay(() => this.restore({ blocks: r.blocks, marks: r.marks, after: null, caret: s.caret }, s.blocks));
  }

  /**
   * Zpět / Znovu by a key (#741). A held key comes faster than a step of a long script is drawn: its repeats wait for the
   * step before to be on the screen, and those pressed until then are dropped – else they would pile up and go on after
   * the key is let go. Single presses are never dropped.
   */
  stepByKey(step: 'undo' | 'redo', key: { repeat: boolean; timeStamp: number }) {
    if (key.repeat && (this.stepDrawing || key.timeStamp <= this.stepDrawn)) return;
    this[step]();
    this.untilDrawn();
  }

  /** The page changed (a step, the app's refresh after it): a held Ctrl+Z / Ctrl+Y waits until it is on the screen. */
  untilDrawn() {
    const mine = (this.stepDrawing = {});
    // The frame with it, then a task after that.
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (this.stepDrawing !== mine) return;
        this.stepDrawing = null;
        this.stepDrawn = performance.now();
      }),
    );
  }
  /** The last change that is not on the screen yet; when the last one was. */
  private stepDrawing: object | null = null;
  private stepDrawn = -1;
  /** The last key down, while it is held: the browser's own „historyUndo“ says neither that it repeats nor when it was pressed. */
  private heldKey: { repeat: boolean; timeStamp: number } | null = null;

  /** The change event comes from Zpět / Znovu (true while it runs): its other data are its step's side. */
  replaying = false;
  /**
   * How many times Zpět / Znovu moved through the history (#519): data the app derives later from a change (the
   * locked pages' anchors, tracked a moment after) knows whether the change was a step of the history put back
   * – then it belongs to no new step.
   */
  historyMoves = 0;
  /** Which state of the history the script is in now, and which one it was in before the last step (#805). */
  historyAt = 0;
  historyFrom = 0;
  private historyTo(d: 1 | -1) {
    this.historyFrom = this.historyAt;
    this.historyAt += d;
  }
  private replay(f: () => void) {
    this.replaying = true;
    try {
      f();
    } finally {
      this.replaying = false;
    }
  }

  /**
   * Other data changed together with the last edit (#271: the shots of a deleted scene): undone and redone
   * with it, in the same step of Zpět / Znovu. False = no step to add it to (nothing recorded).
   */
  addSide(side: StepSide): boolean {
    const top = this.undoStack[this.undoStack.length - 1];
    if (!top) return false;
    const prev = top.side;
    const fits = [prev?.fits, side.fits].filter((f) => !!f);
    top.side = prev
      ? {
          ...(fits.length ? { fits: (now: readonly Block[]) => fits.every((f) => f!(now)) } : {}),
          undo: (on) => {
            side.undo(on);
            prev.undo(on);
          },
          redo: (on) => {
            prev.redo(on);
            side.redo(on);
          },
        }
      : side;
    return true;
  }

  /** Text moved by the edit being made (its step recorded): the marks on it go with it, in the same step (#790). */
  private textMoved(move: TextMove) {
    const side = this.ev.textMoved?.(move);
    if (side) this.addSide(side);
  }
  /** … as pieces of the elements' texts `was` that are in the elements `els` now. Once in a step, when it is done. */
  private moved(was: [HTMLElement, string][], els: HTMLElement[], pieces: MovedPiece[]) {
    if (!this.ev.textMoved) return;
    const id = (el: HTMLElement) => (el.dataset.id ||= uid());
    this.textMoved({
      was: new Map(was.map(([el, t]) => [id(el), t])),
      now: new Map(els.map((el) => [id(el), textOf(el)])),
      pieces: pieces.map(([from, start, end, to, at]): TextPiece => ({ from: id(from), start, end, to: id(to), at })),
    });
  }

  /** Ids of all the elements shown now (cheap: no blocks are built); the same set as long as they are the same. */
  blockIds(): ReadonlySet<string> {
    this.look();
    return (this.ids ??= new Set(this.els().flatMap((el) => el.dataset.id || [])));
  }

  /**
   * A step of the history put onto the script as it is now (collaborators' changes since stay, #248):
   * the script to show and the step back (the script now, `after` = what is shown next). null = it can't
   * be applied (a collaborator changed the same place): the step is used up, nothing changes, it is said.
   */
  private rebase(s: Snapshot): { blocks: Block[]; marks: Marks; now: Snapshot } | null {
    const cur = this.getBlocks();
    const curMarks = this.marksNow();
    let blocks: Block[] | null = null;
    let marks: Marks | null = null;
    try {
      blocks = s.side?.fits && !s.side.fits(cur) ? null : rebaseStep(s.after ?? cur, s.blocks, cur);
      // The formatting goes with the step too (#353): a collaborator's formatting of the same element = skipped whole.
      if (blocks) marks = rebaseMarks({ blocks: s.after ?? cur, marks: s.afterMarks ?? curMarks }, { blocks: s.blocks, marks: s.marks }, { blocks: cur, marks: curMarks }, blocks);
    } catch {
      blocks = null; // never a half-done step
    }
    if (!blocks || !marks) {
      this.ev.skipped?.();
      return null;
    }
    return { blocks, marks, now: { blocks: cur, after: blocks, caret: this.caretPos(), marks: curMarks, afterMarks: marks } };
  }

  hidePopup() {
    this.popup.hide();
  }

  /** Scene numbers shown in the left margin (data-num, see styles.css). */
  applySceneLabels(labels: Map<string, string>) {
    for (const el of this.els()) {
      if (el.dataset.type !== 'scene') {
        if (el.dataset.num) delete el.dataset.num;
        continue;
      }
      const l = labels.get(el.dataset.id ?? '') ?? '';
      if (el.dataset.num !== l) el.dataset.num = l;
    }
  }

  /**
   * Colours of the script (#278, D-147): a block's colour by id (a heading by the rules, a character's
   * dialogue); `--hl` the tint behind it, `--hl-mark` the solid colour of its edge mark (paper.css).
   */
  /**
   * The selection as two places in the script (#355: moved into the stash) – paragraph ids and offsets, in the
   * order they were made (anchor, focus); a caret is both. Null = no selection in the script.
   */
  selectionPoints(): { a: { id: string; offset: number }; b: { id: string; offset: number } } | null {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !this.root.contains(sel.anchorNode) || !this.root.contains(sel.focusNode)) return null;
    const a = this.pointFor(sel.anchorNode, sel.anchorOffset);
    const b = this.pointFor(sel.focusNode, sel.focusOffset);
    if (!a || !b) return null;
    for (const p of [a, b]) if (!p.el.dataset.id) p.el.dataset.id = uid();
    return { a: { id: a.el.dataset.id!, offset: a.offset }, b: { id: b.el.dataset.id!, offset: b.offset } };
  }

  /** The place in the script under a point of the screen (#355: an item dropped into the script); null = none. */
  pointAt(x: number, y: number): { id: string; offset: number } | null {
    const d = document as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
    let node: Node | null = null;
    let off = 0;
    const pos = d.caretPositionFromPoint?.(x, y);
    if (pos) [node, off] = [pos.offsetNode, pos.offset];
    else {
      const r = document.caretRangeFromPoint?.(x, y);
      if (r) [node, off] = [r.startContainer, r.startOffset];
    }
    const p = node && this.root.contains(node) ? this.pointFor(node, off) : null;
    if (!p) return null;
    if (!p.el.dataset.id) p.el.dataset.id = uid();
    return { id: p.el.dataset.id, offset: p.offset };
  }

  /** Marks the headings of omitted scenes (#355, D-173) – their content is in the stash. */
  applyOmitted(ids: ReadonlySet<string>) {
    for (const el of this.els()) {
      const on = el.dataset.type === 'scene' && ids.has(el.dataset.id ?? '');
      if (on !== (el.dataset.omitted === '1')) {
        // The scene number (::after) stays; the tooltip says where the content is (#355).
        if (on) {
          el.dataset.omitted = '1';
          el.title = 'Vypuštěná scéna – obsah je v odkladišti';
        } else {
          delete el.dataset.omitted;
          el.removeAttribute('title');
        }
      }
    }
  }

  applyColors(colors: ReadonlyMap<string, string>) {
    this.colors = colors;
    for (const el of this.els()) this.paintEl(el);
  }

  /** The colours last applied: kept by elements drawn anew (Zpět / Znovu, a collaborator's change) until the next refresh. */
  private colors: ReadonlyMap<string, string> = new Map();

  private paintEl(el: HTMLElement) {
    const c = this.colors.get(el.dataset.id ?? '');
    const type = el.dataset.type ?? '';
    if (!c) {
      if (el.dataset.hl !== undefined) {
        delete el.dataset.hl;
        delete el.dataset.hlType;
        el.style.removeProperty('--hl');
        el.style.removeProperty('--hl-mark');
      }
      return;
    }
    // The tint depends on the type (a heading stronger): redrawn when either changed.
    if (el.dataset.hl === c && el.dataset.hlType === type) return;
    el.dataset.hl = c;
    el.dataset.hlType = type;
    el.style.setProperty('--hl', tint(c, type === 'scene' ? 0.22 : 0.14));
    el.style.setProperty('--hl-mark', c);
  }

  /**
   * A step of Zpět / Znovu that changes only data outside the script (#278: colours): the script stays as
   * it is, the side is undone and redone. Ends a typing burst first (never joined with it).
   */
  recordSide(side: StepSide) {
    this.record();
    this.undoStack[this.undoStack.length - 1].side = side;
  }

  /** A side-only step that turned out to change nothing (a colour picked back): out of the history when it is the last one. */
  dropSide(side: StepSide) {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top?.side === side && sameBlocks(top.blocks, this.getBlocks()) && sameMarks(top.marks, this.marksNow())) this.undoStack.pop();
  }

  /** Viewers of a shared project can read and comment but not type. */
  setReadOnly(ro: boolean) {
    this.root.contentEditable = ro ? 'false' : 'true';
    this.root.classList.toggle('read-only', ro);
    if (ro) this.popup.hide();
  }

  // ------------------------------------------------------------------ formatting (#353, D-175)

  /** The formatting of the script as the project keeps it (`Project.textMarks`). */
  getTextMarks(blocks: readonly Block[] = this.getBlocks()): TextMark[] {
    this.syncMarks(false);
    return flatMarks(this.fm, blocks);
  }

  /** The formatting by element (the shared document's texts, engine.ts). */
  marksById(): Map<string, Span[]> {
    return this.marksNow();
  }

  /** A copy of the formatting, fitting the text shown now. */
  private marksNow(): Marks {
    this.syncMarks(false);
    return copyMarks(this.fm);
  }

  /** The formatting becomes exactly `by` for the elements of `blocks` (their texts as given). */
  private setAllMarks(blocks: readonly Block[], by: ReadonlyMap<string, readonly Span[]>, keepPending = false) {
    this.fm = new Map();
    this.fmText = new Map();
    // A format switched at the caret stays while its element's text is as it was (a collaborator's edit elsewhere).
    const p = this.pending;
    this.pending = keepPending && p && blocks.some((b) => b.id === p.id && b.text === p.text) ? p : null;
    for (const b of blocks) {
      const spans = by.get(b.id);
      if (spans?.length) this.setFm(b.id, tidy(spans as Span[], b.text.length), b.text);
    }
  }

  private setFm(id: string, spans: Span[], text: string) {
    if (spans.length) {
      this.fm.set(id, spans);
      this.fmText.set(id, text);
    } else {
      this.fm.delete(id);
      this.fmText.delete(id);
    }
  }

  /**
   * An element's formatting moved to fit its text now (`text`): by the edit since it last fitted – text typed
   * after formatted text takes its format, a format switched at the caret (`pending`) applies to what was typed.
   */
  private fit(id: string, text: string): Span[] {
    const spans = this.fm.get(id);
    const pend = this.pending?.id === id ? this.pending : null;
    const was = this.fmText.get(id) ?? pend?.text;
    if (was === undefined || was === text) return spans ?? [];
    // Typing (the edit ends at the caret, or a format switched at the caret): one place, put by the caret among
    // repeated characters; else (a panel's change, a replacement) every changed place on its own.
    const caret = this.caretIn(id);
    const typed = !!pend || (caret !== undefined && diffText(was, text, caret).newEnd === caret);
    const next = typed ? shift(spans ?? [], was, text, pend?.p, caret) : shiftMany(spans ?? [], was, text);
    if (pend) this.pending = null;
    this.setFm(id, next, text);
    return next;
  }

  /** Where the caret is in an element's text (a collapsed selection in it), to place an edit among repeated characters. */
  private caretIn(id: string): number | undefined {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return undefined;
    const pt = this.pointFor(sel.focusNode, sel.focusOffset);
    return pt && pt.el.dataset.id === id ? pt.offset : undefined;
  }

  /** The formatting of an element as it is now. */
  private spansOf(el: HTMLElement): Span[] {
    if (!el.dataset.id) el.dataset.id = uid();
    return this.fit(el.dataset.id, textOf(el));
  }

  /** Every element's formatting fitted to its text (and drawn with `paint`); that of elements gone is forgotten. */
  private syncMarks(paint: boolean) {
    if (!this.fm.size && !this.pending && (!paint || !this.drawn)) return;
    if (!paint) {
      // Only fitted (#715: with every key in a shared project): the rest of the script has nothing to fit.
      for (const id of new Set([...this.fm.keys(), ...(this.pending ? [this.pending.id] : [])])) {
        const el = this.blockEl(id);
        if (el) this.fitTo(el, id);
        else if (!this.blockIds().has(id)) this.setFm(id, [], '');
      }
      if (this.pending && !this.blockIds().has(this.pending.id)) this.pending = null;
      return;
    }
    const seen = new Set<string>();
    for (const el of this.els()) {
      const id = el.dataset.id;
      if (!id) continue;
      seen.add(id);
      if (this.fm.has(id) || this.pending?.id === id) this.fitTo(el, id);
      // (An element without formatting, looked at since it last changed: nothing to draw or to take away.)
      else if (this.held(el).bare) continue;
      this.paintFormat(el);
    }
    for (const id of [...this.fm.keys()]) if (!seen.has(id)) this.setFm(id, [], '');
    if (this.pending && !seen.has(this.pending.id)) this.pending = null;
  }

  /** An element's formatting fitted to its text now. */
  private fitTo(el: HTMLElement, id: string) {
    const { text } = this.held(el);
    // Changed text: what is drawn is checked again (a character typed at a span's edge).
    if (this.fmText.get(id) !== text) delete el.dataset.fmk;
    this.fit(id, text);
  }

  /** Draws an element's formatting as spans – only when what is drawn differs (while an input method composes in it only with `always`). */
  private paintFormat(el: HTMLElement, always = false) {
    const spans = this.fm.get(el.dataset.id ?? '');
    if (!spans?.length && el.dataset.fmk === undefined && !el.querySelector('.fm')) {
      this.held(el).bare = true;
      return;
    }
    const text = textOf(el);
    const key = spans?.length ? `${text.length}:${spansKey(spans)}` : '';
    if (key && el.dataset.fmk === key) return;
    if (!always && this.composing && el.contains(window.getSelection()?.anchorNode ?? null)) return;
    const want = wholeRuns(text, spans ?? []);
    const have = domRuns(el, isSplitMark);
    if (!have || !sameRuns(have, want)) {
      this.redrawRuns(el, want);
      if (want.some((r) => r.f.fn) || (have ?? []).some((r) => r.f.fn)) this.numberFootnotes();
    }
    if (key) el.dataset.fmk = key;
    else delete el.dataset.fmk;
  }

  /** An element drawn anew from its pieces of text; the marks of page breaks and the selection stay where they were. */
  private redrawRuns(el: HTMLElement, runs: Run[]) {
    const back = this.holdIn(el);
    const marks = Array.from(el.children)
      .filter(isSplitMark)
      .map((m) => ({ m, at: offsetIn(el, m) }));
    const text = runs.map((r) => r.t).join('');
    el.replaceChildren(...runNodes(runs));
    if (runs.some((r) => STYLE_KINDS.some((k) => r.f[k]) || r.f.highlight || r.f.fn)) this.drawn = true;
    if (text === '' || text.endsWith('\n')) el.appendChild(document.createElement('br'));
    for (const { m, at } of marks) this.insertAt(el, at, m);
    back();
  }

  /** The selected pieces of the elements (one collapsed piece = the caret); null = no selection in the script. */
  private segments(): { el: HTMLElement; s: number; e: number }[] | null {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !this.root.contains(sel.anchorNode)) return null;
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    const b = this.pointFor(r.endContainer, r.endOffset);
    if (!a || !b) return null;
    const els = this.els();
    const ia = els.indexOf(a.el);
    const ib = els.indexOf(b.el);
    if (ia < 0 || ib < ia) return null;
    const out: { el: HTMLElement; s: number; e: number }[] = [];
    for (let i = ia; i <= ib; i++) out.push({ el: els[i], s: i === ia ? a.offset : 0, e: i === ib ? b.offset : textOf(els[i]).length });
    return out;
  }

  /** What the format bar shows; null = no caret in the script. */
  formatState(): FormatState | null {
    const segs = this.segments();
    if (!segs) return null;
    const real = segs.filter((x) => x.e > x.s);
    const on = { bold: false, italic: false, underline: false, strike: false } as Record<StyleKind, boolean>;
    if (!real.length) {
      const { el, s } = segs[0];
      const f = typingFormat(this.spansOf(el), textOf(el).length, s);
      const p = this.pending && this.pending.id === el.dataset.id && this.pending.offset === s ? this.pending.p : {};
      for (const k of STYLE_KINDS) on[k] = p[k] ?? !!f[k];
      const hl = p.highlight === undefined ? f.highlight : p.highlight || undefined;
      return { on, highlight: hl ?? null, range: false };
    }
    for (const k of STYLE_KINDS) on[k] = real.every((x) => covers(this.spansOf(x.el), x.s, x.e, k));
    const first = formatAt(this.spansOf(real[0].el), real[0].s).highlight;
    const hl = first && real.every((x) => covers(this.spansOf(x.el), x.s, x.e, 'highlight', first)) ? first : null;
    return { on, highlight: hl, range: true };
  }

  /** Whether formatting can be changed here now (writable, not in text „Jen piš dál“ locks). */
  private mayFormat(): boolean {
    return this.root.contentEditable !== 'false' && this.mayEdit('other');
  }

  /** A format switched at the caret: for the text typed there next. */
  private setPending(change: (p: Pending, f: ReturnType<typeof typingFormat>) => Pending): boolean {
    const segs = this.segments();
    const seg = segs?.[0];
    if (!seg) return false;
    const id = seg.el.dataset.id ?? '';
    const text = textOf(seg.el);
    const base = this.pending && this.pending.id === id && this.pending.offset === seg.s ? this.pending.p : {};
    this.pending = { id, offset: seg.s, text, p: change({ ...base }, typingFormat(this.spansOf(seg.el), text.length, seg.s)) };
    this.ev.format?.();
    return true;
  }

  /** One step of Zpět / Znovu that changes the formatting of the selected pieces; false = nothing changed. */
  private formatStep(change: (spans: Span[], len: number, s: number, e: number) => Span[]): boolean {
    const segs = (this.segments() ?? []).filter((x) => x.e > x.s);
    if (!segs.length) return false;
    const next = segs.map((x) => {
      const id = x.el.dataset.id!;
      const text = textOf(x.el);
      const cur = this.spansOf(x.el);
      return { el: x.el, id, text, cur, spans: change(cur, text.length, x.s, x.e) };
    });
    if (next.every((n) => sameSpans(n.cur, n.spans))) return false;
    const sel = window.getSelection();
    const a = sel && sel.rangeCount ? this.pointFor(sel.anchorNode, sel.anchorOffset) : null;
    const f = sel && sel.rangeCount ? this.pointFor(sel.focusNode, sel.focusOffset) : null;
    this.record();
    for (const n of next) {
      this.setFm(n.id, n.spans, n.text);
      this.paintFormat(n.el);
    }
    if (a && f) this.placeSelection(a.el, a.offset, f.el, f.offset);
    this.changed();
    return true;
  }

  /** Bold, italic, underline or strikethrough on / off for the selection (all of it has it: off). */
  toggleFormat(k: StyleKind): boolean {
    if (!this.mayFormat()) return false;
    const segs = this.segments();
    if (!segs) return false;
    const real = segs.filter((x) => x.e > x.s);
    if (!real.length) return this.setPending((p, f) => ({ ...p, [k]: !(p[k] ?? !!f[k]) }));
    const all = real.every((x) => covers(this.spansOf(x.el), x.s, x.e, k));
    return this.formatStep((spans, len, s, e) => (all ? removeMark(spans, len, s, e, k) : addMark(spans, len, s, e, k)));
  }

  /** Highlights the selection with a colour; null = removes the highlight. */
  setHighlight(c: HlColor | null): boolean {
    if (!this.mayFormat()) return false;
    const segs = this.segments();
    if (!segs) return false;
    if (!segs.some((x) => x.e > x.s)) return this.setPending((p) => ({ ...p, highlight: c ?? false }));
    return this.formatStep((spans, len, s, e) => (c ? addMark(spans, len, s, e, 'highlight', c) : removeMark(spans, len, s, e, 'highlight')));
  }

  /** Ctrl/⌘+Shift+A: highlighted all over = the highlight goes, else the colour `c`. */
  toggleHighlight(c: HlColor): boolean {
    const st = this.formatState();
    if (!st) return false;
    if (!st.range) return this.setHighlight(st.highlight ? null : c);
    const segs = (this.segments() ?? []).filter((x) => x.e > x.s);
    const all = segs.every((x) => covers(this.spansOf(x.el), x.s, x.e, 'highlight'));
    return this.setHighlight(all ? null : c);
  }

  /** „Vymazat formátování“: no style and no highlight on the selection (at the caret: for the text typed next). */
  clearFormat(): boolean {
    if (!this.mayFormat()) return false;
    const segs = this.segments();
    if (!segs) return false;
    if (!segs.some((x) => x.e > x.s)) return this.setPending(() => ({ bold: false, italic: false, underline: false, strike: false, highlight: false }));
    return this.formatStep((spans, len, s, e) => clearMarks(spans, len, s, e));
  }

  // ------------------------------------------------------------------ footnotes (#359, D-177)

  /** The footnote of a mark in the script (a node inside its character's span); null = none. */
  footnoteAt(node: Node | null): { blockId: string; id: string; text: string } | null {
    const span = (node instanceof HTMLElement ? node : node?.parentElement)?.closest<HTMLElement>(`.${FN_CLASS}`);
    const el = span?.closest<HTMLElement>('.el');
    if (!span || !el || el.parentElement !== this.root || !el.dataset.id) return null;
    const id = span.dataset.fn ?? '';
    const n = this.spansOf(el).find((m) => m.k === 'footnote' && m.n?.id === id)?.n;
    return n ? { blockId: el.dataset.id, id: n.id, text: n.text } : null;
  }

  /**
   * A footnote at the caret (the end of a selection), as one step of Zpět / Znovu: its mark right after the
   * character before the caret. One there already: that one. Null = not here (no character before the caret,
   * a working note, read-only, the locked part of „Jen piš dál“).
   */
  insertFootnote(): { blockId: string; id: string; text: string; fresh: boolean } | null {
    if (!this.mayFormat()) return null;
    const segs = this.segments();
    // A selection ending at the start of the next element (a triple click): its last element with text in it.
    const seg = segs?.filter((x) => x.e > x.s).pop() ?? segs?.[segs.length - 1];
    if (!seg || !seg.el.dataset.id) return null;
    const pos = seg.e;
    const type = this.typeOf(seg.el);
    if (pos < 1 || type === 'note') return null;
    const text = textOf(seg.el);
    const cur = this.spansOf(seg.el);
    const had = cur.find((m) => m.k === 'footnote' && m.e === pos);
    if (had?.n) return { blockId: seg.el.dataset.id, id: had.n.id, text: had.n.text, fresh: false };
    const n = { id: uid(), text: '' };
    this.record();
    this.fnStep = this.undoStack[this.undoStack.length - 1] ?? null;
    this.setFm(seg.el.dataset.id, tidy([...cur, { s: pos - 1, e: pos, k: 'footnote', n }], text.length), text);
    this.paintFormat(seg.el);
    this.focusEl(seg.el, pos, false);
    this.changed();
    return { blockId: seg.el.dataset.id, id: n.id, text: '', fresh: true };
  }

  /**
   * A footnote's text changed (one step of Zpět / Znovu; `sameStep`: part of the step that inserted it – the
   * text of a new footnote); false = no such footnote or no change.
   */
  setFootnote(id: string, text: string, sameStep = false): boolean {
    return this.footnoteStep(id, (m) => ({ ...m, n: { id, text } }), sameStep);
  }

  /** The caret right after a footnote's mark (its bubble closed). */
  focusFootnote(id: string) {
    for (const el of this.els()) {
      const m = this.fm.has(el.dataset.id ?? '') ? this.spansOf(el).find((x) => x.k === 'footnote' && x.n?.id === id) : undefined;
      if (m) return this.focusEl(el, m.e, false);
    }
  }

  /** A footnote removed (its mark; the text of the script stays) as one step of Zpět / Znovu (`sameStep`: of the step before). */
  removeFootnote(id: string, sameStep = false): boolean {
    return this.footnoteStep(id, () => null, sameStep);
  }

  /** The step that inserted the last new footnote (`dropStep` forgets only that one). */
  private fnStep: unknown = null;

  /**
   * The step of Zpět that inserted the last new footnote forgotten (left empty and removed again: as if never
   * inserted) – only while it is still the last step.
   */
  dropStep() {
    if (this.fnStep && this.undoStack[this.undoStack.length - 1] === this.fnStep) this.undoStack.pop();
    this.fnStep = null;
  }

  private fnQueued = false;
  /**
   * The footnotes' numbers (#359): through the script as printed (`data-n`, drawn after the mark) – the ones
   * hidden by „Jen piš dál“ counted too; a working note's own get none (a star).
   */
  private numberFootnotes() {
    if (this.fnQueued) return;
    this.fnQueued = true;
    queueMicrotask(() => {
      this.fnQueued = false;
      let n = 0;
      for (const m of Array.from(this.root.querySelectorAll<HTMLElement>(`.${FN_CLASS}`))) {
        if (m.closest('.el')?.getAttribute('data-type') === 'note') {
          delete m.dataset.n;
          continue;
        }
        const v = String(++n);
        if (m.dataset.n !== v) m.dataset.n = v;
      }
    });
  }

  private footnoteStep(id: string, change: (m: Span) => Span | null, sameStep = false): boolean {
    if (this.root.contentEditable === 'false') return false;
    for (const el of this.els()) {
      const cur = this.fm.has(el.dataset.id ?? '') ? this.spansOf(el) : [];
      const at = cur.findIndex((m) => m.k === 'footnote' && m.n?.id === id);
      if (at < 0) continue;
      if (!this.mayEdit('other') || this.locked(el)) return false;
      const next = change(cur[at]);
      if (next && next.n?.text === cur[at].n?.text) return false;
      const text = textOf(el);
      const spans = cur.filter((_, k) => k !== at);
      if (next) spans.push(next);
      if (!sameStep) this.record();
      this.setFm(el.dataset.id!, tidy(spans, text.length), text);
      this.paintFormat(el);
      this.changed();
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ „Jen piš dál“ (#343, D-167)

  /** The id of the first writable element; the ones before it are hidden and locked (focusmode.ts). null = off. */
  private lockFrom: string | null = null;

  /** Turns „Jen piš dál“ on – written from the caret's element on – or off; that element stays where it is on the screen (#794). */
  setWriteLock(on: boolean) {
    if (!on && this.lockFrom === null) return;
    this.keepPlace(() => {
      const room = on ? this.roomAbove() : 0;
      this.lockTo(on);
      if (room > 0) this.setSpace(room);
    });
  }
  /**
   * How much room the caret's element will miss above it with everything but the one before it hidden – measured while all is
   * shown, so that the page is laid out only once (`keepPlace` corrects what is left). None when it is out of view.
   */
  private roomAbove(): number {
    const view = this.root.closest('.scroll');
    const el = view?.clientHeight ? this.getCaret()?.el : undefined;
    const prev = el?.previousElementSibling;
    if (!view || !el || !prev || !this.inView(el, view)) return 0;
    const zoom = cssZoomOf(this.root);
    const px = (of: Element, name: 'paddingTop' | 'marginTop') => (parseFloat(getComputedStyle(of)[name]) || 0) * zoom;
    const above = this.root.getBoundingClientRect().top + view.scrollTop + px(this.root, 'paddingTop') + px(prev, 'marginTop') - prev.getBoundingClientRect().top;
    return -above / zoom;
  }
  private inView(el: HTMLElement, view: Element, v = insideOf(view)): boolean {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.bottom > v.top && r.top < v.bottom;
  }
  private setSpace(px: number) {
    this.space = px;
    this.root.style.setProperty('--kw-space', `${px}px`);
  }

  /**
   * `f` hides or shows what is around the text: the element with the caret (out of view: the first one in it) stays where
   * it is on the screen – its line with the caret, also when a page starts there now or the text before it changed (#828).
   * Hidden now, there is only the caret to go to. `live`: a collaborator's change, maybe with every letter of theirs (#850) –
   * a scrolling under way is not interrupted.
   */
  keepPlace(f: () => void, live = false) {
    if (live && (this.touching?.isConnected || performance.now() - this.scrolledAt < SCROLL_MS)) return f();
    const view = this.root.closest('.scroll');
    const box = view && insideOf(view);
    const seen = (el: HTMLElement | undefined): el is HTMLElement => !!el && !!view && this.inView(el, view, box!);
    const caret = view?.clientHeight ? (this.getCaret()?.el ?? this.els()[this.lastCaret?.index ?? -1]) : undefined;
    const place = this.getCaret()?.offset ?? this.lastCaret?.offset ?? null;
    // (Of a long paragraph maybe only lines without the caret are in view.)
    const y = live && box && caret && place !== null && seen(caret) ? this.lineAt(caret, place) : null;
    const written = seen(caret) && (y === null || (y > box!.top - 10 && y < box!.bottom));
    const el = view?.clientHeight ? (written ? caret : this.els().find(seen)) : undefined;
    const at = el && written ? place : live && el ? this.firstLine(el, box!.top) : null;
    const was = el ? textOf(el) : '';
    const top = el ? this.topOf(el) : 0;
    const line = el && at !== null ? this.lineAt(el, at) : null;
    // A merge may remove that very paragraph: another one in view is held on to then, the nearest first.
    const others: [HTMLElement, number][] = [];
    for (let i = 0, a = el?.nextElementSibling, b = el?.previousElementSibling; i < 60 && (a || b); i++) {
      a = a instanceof HTMLElement && seen(a) ? (others.push([a, this.topOf(a)]), a.nextElementSibling) : null;
      b = b instanceof HTMLElement && seen(b) ? (others.push([b, this.topOf(b)]), b.previousElementSibling) : null;
    }
    f();
    if (!view || !el) return;
    const hidden = !el.getBoundingClientRect().height;
    if (!el.isConnected || (live && hidden)) {
      const [x, y] = others.find(([o]) => o.isConnected && o.getBoundingClientRect().height > 0) ?? [];
      if (x && y !== undefined) this.holdBy(view, () => this.topOf(x) - y);
      return;
    }
    if (hidden) {
      if (caret) this.showCaret(caret);
      return;
    }
    const to = line !== null && at !== null ? offsetAfter(was, textOf(el), at) : 0;
    this.holdBy(view, () => {
      const now = line !== null ? this.lineAt(el, to) : null;
      return now !== null && line !== null ? now - line : this.topOf(el) - top;
    });
  }
  /** Scrolls by what is held `off` its place. */
  private holdBy(view: Element, off: () => number) {
    this.scrollFor(view, off());
    // Too little left above it to scroll by: that much room at the top of the page, as long as the rest is hidden.
    const short = -off();
    if (short < 1 || this.lockFrom === null) return;
    this.setSpace(this.space + short / cssZoomOf(this.root));
    this.scrollFor(view, off());
  }
  /** A place on the first whole line of `el` below `y`, when its text begins above it; null = it does not. */
  private firstLine(el: HTMLElement, y: number): number | null {
    if (this.topOf(el) >= y) return null;
    let [a, b] = [0, textOf(el).length];
    while (a < b) {
      const m = (a + b) >> 1;
      if ((this.lineAt(el, m) ?? y) >= y) b = m;
      else a = m + 1;
    }
    return a;
  }
  /** Scrolls so that something stays where it is on the screen: no scrolling of the user's. */
  private scrollFor(view: Element, by: number) {
    if (by) view.scrollTop += by;
    this.heldTop = view.scrollTop;
  }
  /** Where the text of `el` starts on the screen: below the rest of the page before it, when it starts a new one. */
  private topOf(el: HTMLElement): number {
    const { top } = el.getBoundingClientRect();
    return el.dataset.break ? top + (parseFloat(getComputedStyle(el, '::before').height) || 0) * cssZoomOf(el) : top;
  }
  /** Where the line with this place of the text is on the screen; null = no text there to ask. */
  private lineAt(el: HTMLElement, offset: number): number | null {
    const r = document.createRange();
    r.setStart(...this.nodeAt(el, offset));
    r.collapse(true);
    const rects = r.getClientRects();
    return rects.length ? rects[rects.length - 1].top : null;
  }
  private space = 0;

  private lockTo(on: boolean) {
    this.lockFrom = null;
    this.space = 0;
    this.root.style.removeProperty('--kw-space');
    if (on) {
      const els = this.els();
      const c = this.getCaret();
      const el = c?.el ?? (this.lastCaret ? els[Math.min(this.lastCaret.index, els.length - 1)] : els[els.length - 1]);
      if (el) {
        if (!el.dataset.id) el.dataset.id = uid();
        this.lockFrom = el.dataset.id;
      }
    }
    this.markLock();
  }

  get writeLocked(): boolean {
    return this.lockFrom !== null;
  }

  /** The index of the first writable element (-1 = no lock); one gone (Zpět, a collaborator) gives way to the caret's. */
  private lockIndex(): number {
    if (this.lockFrom === null) return -1;
    const els = this.els();
    let i = els.findIndex((el) => el.dataset.id === this.lockFrom);
    if (i < 0) {
      // (Of a selection its start: what is selected was writable.)
      const sel = window.getSelection();
      const ends = sel?.rangeCount ? [this.pointFor(sel.anchorNode, sel.anchorOffset), this.pointFor(sel.focusNode, sel.focusOffset)] : [];
      i = Math.min(...ends.map((c) => (c ? els.indexOf(c.el) : -1)), els.length);
      if (i === els.length) i = -1;
      if (i < 0) i = els.length - 1;
      if (i < 0) return -1;
      if (!els[i].dataset.id) els[i].dataset.id = uid();
      this.lockFrom = els[i].dataset.id!;
    }
    return i;
  }

  /** The marks the CSS hides and dims by (focus.css): the first writable element and the one above it. */
  private markLock() {
    const i = this.lockIndex();
    this.root.classList.toggle('kw', i >= 0);
    const els = i >= 0 ? this.els() : [];
    for (const el of Array.from(this.root.querySelectorAll<HTMLElement>('.kw-from, .kw-prev'))) {
      if (el !== els[i] && el !== els[i - 1]) el.classList.remove('kw-from', 'kw-prev');
    }
    if (i < 0) return;
    els[i].classList.add('kw-from');
    els[i].classList.remove('kw-prev');
    if (i > 0) {
      els[i - 1].classList.add('kw-prev');
      els[i - 1].classList.remove('kw-from');
    }
  }

  /** Whether the lock lets an edit of the selection (or of the given range) through. */
  private mayEdit(kind: EditKind, range?: AbstractRange | null): boolean {
    const b = this.lockIndex();
    if (b < 0) return true;
    const sel = window.getSelection();
    const r: AbstractRange | null = range ?? (sel && sel.rangeCount ? sel.getRangeAt(0) : null);
    if (!r) return true;
    const a = this.pointFor(r.startContainer, r.startOffset);
    const z = this.pointFor(r.endContainer, r.endOffset);
    if (!a || !z) return true; // not in the script: nothing of it changes
    const els = this.els();
    // Empty as enter() sees it: only its type changes there.
    const t = textOf(a.el);
    const empty = t.trim() === '' || (this.typeOf(a.el) === 'parenthetical' && isEmptyParen(t));
    return editAllowed({ startIndex: els.indexOf(a.el), startOffset: a.offset, endIndex: els.indexOf(z.el), collapsed: r.collapsed, startEmpty: empty }, kind, b);
  }

  /** Selects everything from the start of the writable element to the end of the script. */
  private selectWritable() {
    const b = this.lockIndex();
    const sel = window.getSelection();
    const els = this.els();
    if (b < 0 || !sel) return;
    const last = els[els.length - 1];
    if (document.activeElement !== this.root) this.root.focus({ preventScroll: true });
    const r = document.createRange();
    r.setStart(els[b], 0);
    r.setEnd(last, last.childNodes.length);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /** The selection collapsed into the writable part: at its anchor when that is writable, else the boundary's start. */
  private collapseToWritable() {
    const b = this.lockIndex();
    const sel = window.getSelection();
    if (b < 0 || !sel || !sel.rangeCount) return;
    const els = this.els();
    const a = this.pointFor(sel.anchorNode, sel.anchorOffset);
    if (a && els.indexOf(a.el) >= b) this.setCaret(a.el, a.offset);
    else this.setCaret(els[b], 0);
  }

  /** After Zpět / Znovu: the caret's element above the boundary becomes writable (the user's own step back). */
  private lockToCaret() {
    if (this.lockFrom === null) return;
    const c = this.getCaret();
    if (c && this.els().indexOf(c.el) < this.lockIndex()) {
      if (!c.el.dataset.id) c.el.dataset.id = uid();
      this.lockFrom = c.el.dataset.id;
    }
    this.markLock();
  }

  /** A selection change under the lock (focusmode.ts `selectionVerdict`); true = the selection was moved. */
  private checkLock(sel: Selection): boolean {
    const b = this.lockIndex();
    if (b < 0 || !sel.rangeCount) return false;
    const a = this.pointFor(sel.anchorNode, sel.anchorOffset);
    const f = this.pointFor(sel.focusNode, sel.focusOffset);
    if (!a || !f) return false;
    const els = this.els();
    const last = els[els.length - 1];
    const v = selectionVerdict(
      { anchorIndex: els.indexOf(a.el), anchorOffset: a.offset, focusIndex: els.indexOf(f.el), focusOffset: f.offset, collapsed: sel.isCollapsed, count: els.length, lastLength: textOf(last).length },
      b,
    );
    if (v.kind === 'clamp') {
      this.setCaret(els[b], 0);
      return true;
    }
    if (v.kind === 'selectWritable') {
      this.selectWritable();
      return true;
    }
    if (v.kind === 'slide') {
      const el = els[v.to];
      if (!el.dataset.id) el.dataset.id = uid();
      this.lockFrom = el.dataset.id;
      this.markLock();
    } else if (v.kind === 'end') {
      this.setWriteLock(false);
      this.ev.lockEnded?.('nav');
      // The place was hidden while it was scrolled to (focusBlock, a search result): shown now, scrolled to again.
      a.el.scrollIntoView?.({ block: 'center' });
    }
    return false;
  }

  /**
   * Applies a document changed elsewhere (a collaborator) without resetting the local caret:
   * only elements whose type/text differ are touched, and the caret is shifted when text was
   * inserted or removed before it. `keepHistory` (collaborators' live changes, a merge, #248): Zpět / Znovu
   * stay – their steps are put onto the script as it is then (`rebase`), never undoing the others' change;
   * false (another history of the document is shown – opening a shared project, its own version back):
   * the history is cleared. The synopsis / colour become exactly the given ones (#249).
   */
  applyExternal(blocks: Block[], keepHistory = false, marks?: readonly TextMark[]) {
    this.numberFootnotes();
    const incoming = marks ? groupMarks(marks) : null;
    if (keepHistory) {
      const shown = this.getBlocks();
      const shownMarks = this.marksNow();
      // The script itself unchanged (they changed the Bible, the Beat Board …): nothing to do – typing goes on
      // as the same step.
      if (sameBlocks(shown, blocks) && (!incoming || sameMarks(shownMarks, incoming))) return;
      // The step on top ends here: the script right after it is what is shown now.
      const top = this.undoStack[this.undoStack.length - 1];
      if (top && !top.after) {
        top.after = shown;
        top.afterMarks = shownMarks;
      }
    } else this.syncMarks(false);
    const keep = this.holdSelections();
    const findLost = this.watchLost();
    const last = this.lastCaret;
    const lastEl = last?.id ? this.blockEl(last.id) : null;
    const lastText = lastEl ? textOf(lastEl) : '';
    const existing = new Map(this.els().map((el) => [el.dataset.id ?? '', el]));
    const frag: HTMLElement[] = [];
    for (const b of blocks) {
      let el = existing.get(b.id);
      if (el) {
        existing.delete(b.id);
        if (el.dataset.type !== b.type) el.dataset.type = b.type;
        const old = textOf(el);
        if (old !== b.text) {
          this.setText(el, b.text);
          // Their text: a format switched here at the caret is not for it.
          if (this.pending?.id === b.id) this.pending = null;
        }
      } else {
        el = this.makeEl(b.type, b.text, b.id);
      }
      // Exactly (#249): a synopsis / colour a collaborator removed is gone here too (never sent back).
      const m = metaOfBlock(b);
      if (m) this.meta.set(b.id, m);
      else this.meta.delete(b.id);
      this.paintImage(el);
      frag.push(el);
    }
    if (!frag.length) frag.push(this.makeEl('scene', ''));
    this.arrange(frag);
    // The formatting (#353): exactly theirs when given, else each element's own moved with its text.
    if (incoming) this.setAllMarks(blocks, incoming, true);
    this.syncMarks(true);
    keep();
    // The caret to come back to (the focus is elsewhere, e.g. on „Načíst“, #828) stays at its words too.
    if (last && lastEl && this.lastCaret === last) this.lastCaret = { ...last, offset: offsetAfter(lastText, textOf(lastEl), last.offset) };
    findLost(keepHistory);
    if (!keepHistory) {
      this.cutText = null;
      this.undoStack = [];
      this.redoStack = [];
    }
    this.followCaret();
    // Typing goes on as a new step: theirs and mine are never one step.
    this.endBurst();
    if (this.lockFrom !== null) this.markLock();
  }

  // ------------------------------------------------------------------ the caret's paragraph is gone (#839, D-282)

  /** The place of a paragraph that is gone, when the caret still stands there. */
  private lostHere(): Lost | null {
    const p = this.lost;
    const c = p && window.getSelection()?.isCollapsed ? this.getCaret() : null;
    return p && c?.el === p.el && c.offset === this.lostOffset(p) ? p : null;
  }
  private lostOffset(p: Lost): number {
    return p.after ? textOf(p.el).length : 0;
  }

  /**
   * Before a collaborator's change: the returned function finds out after it whether what the caret (or the whole selection) was
   * in is gone, and then puts the caret there. `same`: the same script as before, surely.
   */
  private watchLost(): (same: boolean) => void {
    const was = this.els();
    const sel = window.getSelection();
    const r = sel?.rangeCount && this.root.contains(sel.anchorNode) && this.root.contains(sel.focusNode) ? sel.getRangeAt(0) : null;
    const last = this.lastCaret?.id ? this.blockEl(this.lastCaret.id) : null;
    const a = r ? this.pointFor(r.startContainer, r.startOffset)?.el : last;
    const b = r ? this.pointFor(r.endContainer, r.endOffset)?.el : last;
    const caret = !r || r.collapsed;
    const before = r ? this.lostHere() : this.lost?.el === last ? this.lost : null;
    return (same) => {
      this.lost = null;
      if (!a || !b) return;
      const now = this.els();
      const [i, j] = [was.indexOf(a), was.indexOf(b)];
      let p = before?.el.isConnected ? before : null;
      if (!p && i >= 0 && was.slice(i, j + 1).every((el) => !el.isConnected) && (same || was.some((el) => el.isConnected))) {
        const to = gonePlace(was, now, textOf, i, j);
        const c = caret ? null : this.getCaret();
        // (Of a selection maybe only its words are elsewhere.)
        if (caret || (sel?.isCollapsed && c?.el === to.el && c.offset === to.offset)) p = { el: to.el, after: to.after };
      }
      if (!p) return;
      const at = { el: p.el, offset: this.lostOffset(p) };
      if (r) this.putBack(at, at);
      this.lastCaret = { index: this.lastCaret?.index ?? -1, offset: at.offset, id: p.el.dataset.id };
      this.lost = p;
      this.popup.hide();
    };
  }

  /** The caret stands where its paragraph was: an empty one of its own there, with the caret in it (the step is recorded already). Null = it does not. */
  private ownPlace(): HTMLElement | null {
    const p = this.lostHere();
    if (!p) return null;
    const own = this.makeEl('action', '');
    if (p.after) p.el.after(own);
    else p.el.before(own);
    const id = own.dataset.id!;
    // „Jen piš dál“ (#343): written from it on – the one the caret only stands at is nobody's here to write in.
    if (this.lockFrom !== null && this.lockFrom === p.el.dataset.id) this.lockFrom = id;
    // A format switched at the caret is for what is written.
    const pend = this.pending?.id === p.el.dataset.id ? this.pending : null;
    this.focusEl(own, 0);
    // (The browser tells of the caret's move after the first letters: they are one step of Zpět with the rest.)
    this.lastCaret = { index: this.els().indexOf(own), offset: 0, id };
    if (pend) this.pending = { id, offset: 0, text: '', p: pend.p };
    return own;
  }

  /** Nothing was composed after all: no empty paragraph stays, nor its step. */
  private dropComposed() {
    const made = this.composedIn;
    this.composedIn = null;
    if (!made?.el.isConnected || textOf(made.el) !== '' || !made.lost.el.isConnected) return;
    if (made.step && this.undoStack[this.undoStack.length - 1] === made.step) {
      this.undoStack.pop();
      this.historyTo(-1);
    }
    this.endBurst();
    made.el.remove();
    this.focusEl(made.lost.el, this.lostOffset(made.lost), false);
    this.lost = made.lost;
  }

  // ------------------------------------------------------------------ anchors (ScriptNotes)

  /** Id of the element at an index (the caret's), without reading the whole script. */
  blockIdAt(index: number): string | undefined {
    return this.els()[index]?.dataset.id;
  }

  blockEl(id: string): HTMLElement | null {
    this.look();
    if (!this.byId) {
      this.byId = new Map();
      // (The first one of two with the same id, until `normalize` gives the other its own.)
      for (const el of this.els()) if (el.dataset.id && el.classList.contains('el') && !this.byId.has(el.dataset.id)) this.byId.set(el.dataset.id, el);
    }
    return this.byId.get(id) ?? null;
  }

  /** Element id -> position in the script. */
  blockOrder(): Map<string, number> {
    const m = new Map<string, number>();
    this.els().forEach((el, i) => el.dataset.id && m.set(el.dataset.id, i));
    return m;
  }

  /** The current selection as a note anchor (clamped to one element; a bare caret flags the whole line). */
  selectionAnchor(): { blockId: string; start: number; end: number; quote: string } | null {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    if (!a) return null;
    const b = this.pointFor(r.endContainer, r.endOffset);
    const text = textOf(a.el);
    let start = a.offset;
    let end = b && b.el === a.el ? b.offset : text.length;
    if (start === end) {
      start = 0;
      end = text.length;
    }
    if (!a.el.dataset.id) a.el.dataset.id = uid();
    return { blockId: a.el.dataset.id, start, end, quote: text.slice(start, end) };
  }

  /**
   * The selected text by elements (#345: „Označit jako revidované“): every element the selection touches with
   * its selected part; a bare caret = its whole element. None = no caret in the script.
   */
  selectionSpans(): { blockId: string; start: number; end: number }[] {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !this.root.contains(sel.anchorNode)) return [];
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    const b = this.pointFor(r.endContainer, r.endOffset);
    if (!a || !b) return [];
    const els = this.els();
    const i = els.indexOf(a.el);
    const j = els.indexOf(b.el);
    if (i < 0 || j < i) return [];
    const out: { blockId: string; start: number; end: number }[] = [];
    for (let k = i; k <= j; k++) {
      const el = els[k];
      if (!el.dataset.id) el.dataset.id = uid();
      const len = textOf(el).length;
      out.push({ blockId: el.dataset.id, start: k === i ? a.offset : 0, end: k === j ? b.offset : len });
    }
    if (out.length === 1 && out[0].start === out[0].end) {
      out[0].start = 0;
      out[0].end = textOf(els[i]).length;
    }
    return out.filter((s) => s.end > s.start || out.length === 1);
  }

  /** Raw caret / selection (for collaborators' cursors); a multi-element selection is clamped to its first element. */
  selectionInfo(): { blockId: string; start: number; end: number } | null {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !this.root.contains(sel.anchorNode)) return null;
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    if (!a || !a.el.dataset.id) return null;
    const b = this.pointFor(r.endContainer, r.endOffset);
    const end = b && b.el === a.el ? b.offset : textOf(a.el).length;
    return { blockId: a.el.dataset.id, start: a.offset, end };
  }

  /** DOM range for a character span inside an element. */
  rangeFor(blockId: string, start: number, end: number): Range | null {
    const el = this.blockEl(blockId);
    if (!el) return null;
    const locate = (offset: number): [Node, number] => {
      let remaining = offset;
      let last: Node | null = null;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n: Node | null;
      while ((n = walker.nextNode())) {
        const len = (n.nodeValue ?? '').length;
        if (remaining <= len) return [n, remaining];
        remaining -= len;
        last = n;
      }
      return last ? [last, (last.nodeValue ?? '').length] : [el, 0];
    };
    const r = document.createRange();
    try {
      const [sn, so] = locate(start);
      const [en, eo] = locate(Math.max(start, end));
      r.setStart(sn, so);
      r.setEnd(en, eo);
    } catch {
      return null;
    }
    return r;
  }

  /** Scrolls to and selects a span (used when jumping to a ScriptNote). */
  selectRange(blockId: string, start: number, end: number) {
    const el = this.blockEl(blockId);
    const r = this.rangeFor(blockId, start, end);
    if (!el || !r) return;
    if (document.activeElement !== this.root) this.root.focus({ preventScroll: true });
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    this.toCentre(el);
  }

  /** The page rules of the last pagination (#356: the cue's width in the project's format template). */
  private pageRules?: PageRules;

  /** Marks page starts so CSS can draw page gaps and page numbers. */
  applyPagination(p: Pagination, rules?: PageRules) {
    this.pageRules = rules;
    const hold = this.redrawn ? this.holdCaret() : this.pasted ? this.keepInView() : null;
    this.redrawn = this.pasted = false;
    const els = this.els();
    this.paged = { p, els };
    // The columns first: the marks of page breaks inside them use their widths.
    this.drawColumns(p, els);
    els.forEach((el, i) => {
      const br = p.breaks.get(i);
      if (br) {
        // A locked page's label (#345): „12A“.
        const no = br.label ?? String(br.page);
        if (el.dataset.break !== no) el.dataset.break = no;
        writeStyle(el, '--pad', `calc(var(--line) * ${br.pad})`);
      } else this.dropBreak(el);
      this.applySplits(el, p.splits?.get(i));
    });
    hold?.();
  }

  /** Redrawn by a step of Zpět / Znovu or by a panel since the pages were last drawn: new breaks above the caret must not push it away (#729). */
  private redrawn = false;

  /** Pasted since the pages were last drawn: the pages that come with it must not push the caret out of view (#741). */
  private pasted = false;

  /** The pages last drawn and the elements they were drawn for. */
  private paged: { p: Pagination; els: readonly HTMLElement[] } | null = null;

  /**
   * The columns of the dual dialogues with a working note in them again (#724): measured while the script was not on
   * screen, the note had no height; another zoom or font may wrap it elsewhere. Only for the script as it was last paged.
   */
  measureNotes() {
    const { p, els } = this.paged ?? {};
    if (!p || els !== this.els() || !p.duals?.some((d) => els.slice(d.start, d.end).some((el) => el.dataset.type === 'note'))) return;
    this.drawColumns(p, els);
  }

  private drawColumns(p: Pagination, els: readonly HTMLElement[]) {
    const tail = this.applyDuals(p, els);
    writeStyle(this.root, '--tail', `calc(var(--line) * ${Math.max(0, p.linesPerPage - p.lastUsed)}${tail ? ` + ${tail}` : ''})`);
  }

  /** The element starts no page (any more). */
  private dropBreak(el: HTMLElement) {
    if (!el.dataset.break) return;
    delete el.dataset.break;
    el.style.removeProperty('--pad');
  }

  /**
   * The columns of the dual dialogues (#350, D-170) in the flat element list: each element of a pair gets its
   * column (`data-dual`, paper.css), the right column's cue moves up by the height of the left column and the
   * element after a pair down by what the left column is taller – heights as the pagination counts them.
   * Returns that extra height of a pair at the end of the script (for the rest of the last page).
   */
  private applyDuals(p: Pagination, els: readonly HTMLElement[]): string {
    const side = new Map<HTMLElement, 'l' | 'r'>();
    const up = new Map<HTMLElement, string>();
    const after = new Map<HTMLElement, string>();
    let tail = '';
    const prop = (el: HTMLElement, attr: 'dualUp' | 'dualAfter', name: string, v: string | undefined) => {
      if (v === undefined) {
        if (el.dataset[attr] === undefined) return;
        delete el.dataset[attr];
        el.style.removeProperty(name);
      } else {
        if (el.dataset[attr] === undefined) el.dataset[attr] = '';
        writeStyle(el, name, v);
      }
    };
    // The columns first: a note is measured at its column's width.
    for (const d of p.duals ?? []) for (let i = d.start; i < d.end && i < els.length; i++) side.set(els[i], i < d.mid ? 'l' : 'r');
    for (const el of els) {
      const s = side.get(el);
      if (s) {
        if (el.dataset.dual !== s) el.dataset.dual = s;
        // An action after a pair or at a page's start that became a note (#715): its shift and page mark go before it
        // is measured (a note has none, D-165) – counted in, they would move the columns until the next edit.
        if (el.dataset.type === 'note') {
          prop(el, 'dualUp', '--dual-up', undefined);
          prop(el, 'dualAfter', '--dual-after', undefined);
          this.dropBreak(el);
          this.applySplits(el, undefined);
        }
      } else if (el.dataset.dual) delete el.dataset.dual;
    }
    // A box measured on screen is as large as the paper's zoom makes it, a length written into the paper is not (#724).
    let zoom = 0;
    for (const d of p.duals ?? []) {
      const height = (c: { lines: number; pads: number; marks: number }) => `(var(--line) * ${c.lines + c.pads} + (var(--mb) + var(--gap) + var(--mt)) * ${c.marks})`;
      // Working notes in a column (D-165) take room on screen the pages never count: measured here.
      const notes = (a: number, b: number) => {
        let px = 0;
        for (let i = a; i < b && i < els.length; i++) {
          const el = els[i];
          if (el.dataset.type !== 'note') continue;
          px += el.getBoundingClientRect().height / (zoom ||= cssZoomOf(this.root)) + (parseFloat(getComputedStyle(el).marginTop) || 0);
        }
        return px ? ` + ${Math.round(px * 100) / 100}px` : '';
      };
      const left = `(${height(d.cols[0])}${notes(d.start, d.mid)})`;
      const right = `(${height(d.cols[1])}${notes(d.mid, d.end)})`;
      if (els[d.mid]) up.set(els[d.mid], `calc(-1 * ${left})`);
      const extra = `max(0px, ${left} - ${right})`;
      if (els[d.end]) after.set(els[d.end], extra);
      else tail = extra;
    }
    for (const el of els) {
      prop(el, 'dualUp', '--dual-up', up.get(el));
      prop(el, 'dualAfter', '--dual-after', after.get(el));
    }
    return tail;
  }

  /** The marks of the page breaks inside an element (#298); redrawn only when they changed. */
  private applySplits(el: HTMLElement, list: PageSplit[] | undefined) {
    const have = Array.from(el.children).filter(isSplitMark);
    if (!have.length && !list?.length) return;
    // While an input method composes text, the DOM of its element is left alone (the next refresh draws it).
    if (this.composing && el.contains(window.getSelection()?.anchorNode ?? null)) return;
    const want = (list ?? []).map((s) => ({ s, key: `${s.offset}|${s.label ?? s.page}|${s.pad}|${s.more ? 1 : 0}|${s.contd ?? ''}|${s.twin ? 1 : 0}|${el.dataset.dual ?? ''}` }));
    if (have.length === want.length && have.every((m, k) => m.dataset.key === want[k].key && offsetIn(el, m) === want[k].s.offset)) return;

    // The selection by text offsets: kept where it was.
    const back = this.holdIn(el);
    for (const m of have) m.remove();
    el.normalize();
    const len = textOf(el).length;
    for (const { s, key } of want) {
      // Offset 0 also in an empty element (a speech going on in a new, still empty parenthetical / dialogue).
      if (s.offset < 0 || (s.offset > 0 && s.offset >= len)) continue;
      this.insertAt(el, s.offset, this.splitMark(s, key, !!el.dataset.dual));
    }
    back();
  }

  /**
   * The DOM place of a text offset in an element (also inside spans of formatted text, #353). At a page break's
   * offset: after its mark – the caret stays at the start of the text on the next page.
   */
  private nodeAt(el: HTMLElement, off: number): [Node, number] {
    let remaining = off;
    for (const n of textNodes(el)) {
      const l = n.length;
      if (remaining < l || (remaining === l && !isSplitMark(nextAfter(el, n)))) return [n, remaining];
      remaining -= l;
    }
    return [el, el.childNodes.length - (el.lastChild?.nodeName === 'BR' ? 1 : 0)];
  }

  /** Puts the selection back by text offsets (anchor in `a`, focus in `f`). */
  private placeSelection(a: HTMLElement, ao: number, f: HTMLElement, fo: number) {
    const sel = window.getSelection();
    if (!sel) return;
    const [an, aoff] = this.nodeAt(a, ao);
    const [fnode, foff] = this.nodeAt(f, fo);
    try {
      sel.setBaseAndExtent(an, aoff, fnode, foff);
    } catch {
      /* a selection that can't be put back stays as the browser left it */
    }
  }

  /** The selection and the ranges kept for a menu with an end in `el`, which is to be drawn again with the same text: a function that puts them back. */
  private holdIn(el: HTMLElement): () => void {
    const inEl = (...n: (Node | null)[]) => n.some((x) => el.contains(x));
    const sel = window.getSelection();
    const live = !!sel?.rangeCount && inEl(sel.anchorNode, sel.focusNode);
    const ends = live ? [this.pointFor(sel!.anchorNode, sel!.anchorOffset), this.pointFor(sel!.focusNode, sel!.focusOffset)] : [null, null];
    const [a, f] = live && this.isBack(sel!) && !isBackward(sel!) ? [ends[1], ends[0]] : ends;
    const ranges = this.ranges.flatMap((k) => {
      const { startContainer: n, endContainer: m } = k.range;
      const [s, e] = n === k.from && m === k.to && inEl(n, m) ? [this.pointFor(n, k.range.startOffset), this.pointFor(m, k.range.endOffset)] : [null, null];
      return s && e ? [() => this.putRange(k, s, e)] : [];
    });
    return () => {
      for (const put of ranges) put();
      if (a && f) this.putBack(a, f);
    };
  }

  private putRange(k: KeptRange, s: Point, e: Point) {
    k.range.setStart(...this.nodeAt(s.el, s.offset));
    k.range.setEnd(...this.nodeAt(e.el, e.offset));
    [k.from, k.to] = [k.range.startContainer, k.range.endContainer];
  }

  /** The selection back at its places after the page changed under it – not touched when it is there, and never taking the focus. */
  private putBack(a: Point, f: Point) {
    const sel = window.getSelection();
    if (!sel) return;
    const [an, ao] = this.nodeAt(a.el, a.offset);
    const [fn, fo] = this.nodeAt(f.el, f.offset);
    if (sel.anchorNode === an && sel.anchorOffset === ao && sel.focusNode === fn && sel.focusOffset === fo) return;
    const active = document.activeElement;
    if (active === this.root || !sel.rangeCount || (this.root.contentEditable === 'false' && (!active || active === document.body))) {
      if (a.el === f.el && a.offset === f.offset) this.setCaret(a.el, a.offset);
      else this.placeSelection(a.el, a.offset, f.el, f.offset);
      return;
    }
    // The focus is elsewhere (a button, a field) and selecting in the script would take it there: the range alone is moved.
    const back = a.el === f.el ? f.offset < a.offset : !!(f.el.compareDocumentPosition(a.el) & Node.DOCUMENT_POSITION_FOLLOWING);
    const r = sel.getRangeAt(0);
    r.setStart(...(back ? ([fn, fo] as const) : ([an, ao] as const)));
    r.setEnd(...(back ? ([an, ao] as const) : ([fn, fo] as const)));
    // (A range has no direction: selected backwards again once the script has the focus.)
    this.turned = back ? { an, ao, fn, fo } : null;
  }
  private turned: { an: Node; ao: number; fn: Node; fo: number } | null = null;

  /** The selection was made from its end – also one moved while the focus was elsewhere. */
  private isBack(sel: Selection): boolean {
    const [t, r] = [this.turned, sel.getRangeAt(0)];
    return isBackward(sel) || (!!t && !r.collapsed && r.startContainer === t.fn && r.startOffset === t.fo && r.endContainer === t.an && r.endOffset === t.ao);
  }
  private turnBack() {
    const [t, sel] = [this.turned, window.getSelection()];
    if (t && sel?.rangeCount && this.isBack(sel) && !isBackward(sel)) sel.setBaseAndExtent(t.an, t.ao, t.fn, t.fo);
    this.turned = null;
  }

  /**
   * The selection and the ranges kept for a menu, before the script changes under them (a collaborator, a panel, #823): the
   * returned function puts them back at their words (keepselection.ts). One that the change has not touched is left alone –
   * the user may be just making it. `skip`: only the kept ranges (the caret goes elsewhere).
   */
  private holdSelections(): (skip?: boolean) => void {
    const sel = window.getSelection();
    const live = sel?.rangeCount && this.root.contains(sel.anchorNode) && this.root.contains(sel.focusNode) && (document.activeElement === this.root || !sel.isCollapsed) ? sel : null;
    const own = live && { an: live.anchorNode, ao: live.anchorOffset, fn: live.focusNode, fo: live.focusOffset, back: this.isBack(live) };
    const ranges = this.ranges.map((k) => ({ k, sc: k.range.startContainer, so: k.range.startOffset, ec: k.range.endContainer, eo: k.range.endOffset }));
    if (!own && !ranges.length) return () => {};
    const was = this.els();
    const texts = was.map((el) => this.held(el).text);
    const point = (n: Node | null, o: number): Place<HTMLElement> | null => this.pointFor(n, o);
    const ends = own ? [point(own.an, own.ao), point(own.fn, own.fo)] : [null, null];
    // (Moved while the focus was elsewhere, it lost its direction: `isBack`.)
    const [a, f] = live && own?.back && !isBackward(live) ? [ends[1], ends[0]] : ends;
    const places = ranges.map((r) => [point(r.sc, r.so), point(r.ec, r.eo)] as const);
    const is = (p: Point | null, q: Point) => p?.el === q.el && p.offset === q.offset;
    const now = (s: Place<HTMLElement> | null, e: Place<HTMLElement> | null) => (s && e ? movedSelection(was, texts, this.els(), textOf, s, e) : null);
    return (skip = false) => {
      ranges.forEach(({ k, sc, so, ec, eo }, i) => {
        const to = now(...places[i]);
        const r = k.range;
        if (!to || (r.startContainer === sc && r.startOffset === so && r.endContainer === ec && r.endOffset === eo && is(this.pointFor(sc, so), to.s) && is(this.pointFor(ec, eo), to.e))) return;
        this.putRange(k, to.s, to.e);
      });
      if (skip || !own || !sel) return;
      const to = own.back ? now(f, a) : now(a, f);
      if (!to) return;
      const [na, nf] = own.back ? [to.e, to.s] : [to.s, to.e];
      const same = sel.anchorNode === own.an && sel.anchorOffset === own.ao && sel.focusNode === own.fn && sel.focusOffset === own.fo;
      const [pa, pf] = a === ends[0] ? [na, nf] : [nf, na];
      if (!same || !is(this.pointFor(own.an, own.ao), pa) || !is(this.pointFor(own.fn, own.fo), pf)) this.putBack(na, nf);
    };
  }

  private splitMark(s: PageSplit, key: string, dual = false): HTMLElement {
    const m = document.createElement('span');
    m.className = SPLIT_CLASS;
    m.contentEditable = 'false';
    m.setAttribute('aria-hidden', 'true');
    m.dataset.key = key;
    m.style.setProperty('--pad', `calc(var(--line) * ${s.pad})`);
    const part = (cls: string, text: string) => {
      // The words are drawn by CSS from an attribute: the mark has no text of its own.
      const p = document.createElement('span');
      p.className = cls;
      p.dataset.t = text;
      m.append(p);
    };
    // The right column of a dual dialogue breaking with the left one (#350): the left one's mark says the page.
    if (s.twin) m.classList.add('twin');
    if (s.more) {
      m.classList.add('more');
      part('pg-more', MORE_TEXT);
    }
    part('pg-no', `${s.label ?? s.page}.`);
    if (s.contd) {
      m.classList.add('contd');
      // A long cue takes more lines – as the pagination counts them.
      m.style.setProperty('--c', `calc(var(--line) * ${textLines(s.contd, dual ? dualWidth('character') : lineWidth('character', this.pageRules))})`);
      part('pg-cue', s.contd);
    }
    return m;
  }

  /** Puts `node` into an element at a text offset (splitting a text node there – and its span of formatted text, #353). */
  private insertAt(el: HTMLElement, offset: number, node: Node) {
    let remaining = offset;
    for (const n of textNodes(el)) {
      const l = n.length;
      if (remaining === 0) {
        topBefore(el, n).before(node);
        return;
      }
      if (remaining < l) {
        topBefore(el, n.splitText(remaining)).before(node);
        return;
      }
      remaining -= l;
    }
    const last = el.lastChild;
    if (last && last.nodeName === 'BR') last.before(node);
    else el.append(node);
  }

  // ------------------------------------------------------------------ DOM helpers

  /** The elements of the script in order (one list until an element comes or goes). */
  private els(): readonly HTMLElement[] {
    this.look();
    return (this.listed ??= Array.from(this.root.children) as HTMLElement[]);
  }

  /** Takes in the changes of the page the browser has not told yet. */
  private look() {
    const r = this.watch.takeRecords();
    if (r.length) this.note(r);
  }

  /** The id, type and text of a paragraph (after `els` or `look`, which take in what changed on the page). */
  private held(el: HTMLElement): Held {
    let h = this.kept.get(el);
    if (!h) {
      if (!el.dataset.id) el.dataset.id = uid();
      this.kept.set(el, (h = { id: el.dataset.id, type: this.typeOf(el), text: textOf(el) }));
    }
    return h;
  }

  private note(records: readonly MutationRecord[]) {
    for (const r of records) {
      if (r.target === this.root) {
        if (r.type !== 'childList') continue; // its own attributes
        // (Outside the page nothing is watched: a paragraph taken out and put back is read again.)
        for (const list of [r.removedNodes, r.addedNodes]) list.forEach((n) => this.kept.delete(n as HTMLElement));
        this.listed = null;
        this.ids = null;
        this.byId = null;
        this.all = true;
        this.touched.clear(); // all of them are looked through next time
        continue;
      }
      if (r.attributeName === 'data-id') {
        this.ids = null;
        this.byId = null;
        this.all = true;
      }
      const el = this.blockOf(r.target);
      if (el) {
        this.touched.add(el);
        this.kept.delete(el);
      }
    }
  }

  private typeOf(el: HTMLElement): ElementType {
    const t = el.dataset.type as ElementType;
    return ELEMENT_TYPES.includes(t) ? t : 'action';
  }

  private makeEl(type: ElementType, text: string, id: string = uid()): HTMLElement {
    const d = document.createElement('div');
    d.className = 'el';
    d.dataset.type = type;
    d.dataset.id = id;
    this.setText(d, text);
    return d;
  }

  private setText(el: HTMLElement, text: string) {
    el.textContent = text;
    // Drawn plain now: the formatting (#353) is drawn again by the next paintFormat.
    delete el.dataset.fmk;
    // A trailing <br> keeps empty elements (and a trailing soft line break) visible and focusable.
    if (text === '' || text.endsWith('\n')) el.appendChild(document.createElement('br'));
  }

  /** Draws the whole script anew (a project opened). */
  private render(blocks: Block[]) {
    this.numberFootnotes();
    const frag = document.createDocumentFragment();
    for (const b of blocks) {
      const el = this.makeEl(b.type, b.text, b.id);
      this.paintEl(el);
      this.fit(b.id, b.text);
      this.paintFormat(el);
      this.paintImage(el);
      frag.appendChild(el);
    }
    if (!blocks.length) frag.appendChild(this.makeEl('scene', ''));
    this.root.replaceChildren(frag);
  }

  /**
   * The script on the page becomes `blocks` (#729: a step of Zpět / Znovu, scenes moved): what is drawn is what
   * `render` would draw, but only the paragraphs that differ are touched. The others stay with their page breaks,
   * columns and numbers, so the page is as tall as it was and the view has nothing to jump from.
   */
  private redraw(blocks: Block[]) {
    this.numberFootnotes();
    const have = new Map<string, HTMLElement>();
    for (const el of this.els()) if (el.tagName === 'DIV' && el.classList.contains('el') && el.dataset.id && !have.has(el.dataset.id)) have.set(el.dataset.id, el);
    const list = blocks.map((b) => {
      const old = have.get(b.id);
      have.delete(b.id); // (two with the same id: the second one is drawn anew)
      const el = old ?? this.makeEl(b.type, b.text, b.id);
      this.fit(b.id, b.text); // (before the text on the page changes: it asks where the caret is)
      if (old) {
        const was = this.held(old);
        if (old.dataset.type !== b.type) old.dataset.type = b.type;
        if (was.text !== b.text || !this.sound(old, b.text)) this.setTextKeepingBreaks(old, was.text, b.text);
      }
      this.paintEl(el);
      if (!old || this.fm.has(b.id) || !this.held(el).bare) this.paintFormat(el, true);
      this.paintImage(el);
      return el;
    });
    if (!list.length) list.push(this.makeEl('scene', ''));
    // A page that began with a paragraph taken out begins with the next one, until the pages are drawn again.
    const stays = new Set(list);
    let gone: HTMLElement | null = null;
    for (const el of this.els()) {
      if (!stays.has(el)) gone = el.dataset.break ? el : gone;
      else if (gone && el.dataset.type !== 'note') {
        if (!el.dataset.break && el !== list[0]) {
          el.dataset.break = gone.dataset.break;
          writeStyle(el, '--pad', gone.style.getPropertyValue('--pad'));
        }
        gone = null;
      }
    }
    this.arrange(list);
    this.redrawn = true;
  }

  /** The page of the script becomes exactly `list`; the longest run of elements in their order stays, the others move. */
  private arrange(list: readonly HTMLElement[]) {
    const wanted = new Set<Node>(list);
    for (const n of Array.from(this.root.childNodes)) if (!wanted.has(n)) (n as ChildNode).remove();
    const at = new Map(Array.from(this.root.children).map((el, i) => [el, i]));
    const here = list.filter((el) => at.has(el));
    const stay = new Set<Node>([...lis(here.map((el) => at.get(el)!))].map((i) => here[i]));
    let next: Node | null = null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (!stay.has(list[i])) this.root.insertBefore(list[i], next);
      next = list[i];
    }
  }

  /** Whether an element holds its text the way the editor draws it: only its own nodes, the line break at the end when needed. */
  private sound(el: HTMLElement, text: string): boolean {
    const br = text === '' || text.endsWith('\n');
    const last = el.lastChild;
    if (last && last === el.firstChild && last.nodeType === Node.TEXT_NODE) return !br;
    return (last?.nodeName === 'BR') === br && Array.from(el.childNodes).every((n) => isOwn(n) && (n.nodeName !== 'BR' || n === last));
  }

  /** Another text of an element; the marks of its page breaks stay at their places in it until the next pagination. */
  private setTextKeepingBreaks(el: HTMLElement, was: string, text: string) {
    const marks = Array.from(el.children)
      .filter(isSplitMark)
      .map((m) => ({ m, at: offsetIn(el, m) }));
    this.setText(el, text);
    for (const { m, at } of marks) {
      const to = offsetAfter(was, text, at);
      if (to === 0 || to < text.length) this.insertAt(el, to, m);
    }
  }

  private blockOf(node: Node | null): HTMLElement | null {
    while (node && node.parentNode !== this.root) node = node.parentNode;
    return node && node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : null;
  }

  private pointFor(node: Node | null, off: number): Point | null {
    if (!node) return null;
    if (node === this.root) {
      const kids = this.root.children;
      if (!kids.length) return null;
      if (off >= kids.length) {
        const el = kids[kids.length - 1] as HTMLElement;
        return { el, offset: textOf(el).length };
      }
      return { el: kids[off] as HTMLElement, offset: 0 };
    }
    if (!this.root.contains(node)) return null;
    const el = this.blockOf(node);
    if (!el) return null;
    const r = document.createRange();
    r.selectNodeContents(el);
    try {
      r.setEnd(node, off);
    } catch {
      return { el, offset: textOf(el).length };
    }
    return { el, offset: r.toString().length };
  }

  private getCaret(): Point | null {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    return this.pointFor(sel.focusNode, sel.focusOffset);
  }

  private setCaret(el: HTMLElement, offset: number) {
    const sel = window.getSelection();
    if (!sel) return;
    const r = document.createRange();
    r.setStart(...this.nodeAt(el, offset));
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  private focusEl(el: HTMLElement, offset: number, scroll = true) {
    this.lost = null;
    if (document.activeElement !== this.root) this.root.focus({ preventScroll: true });
    this.setCaret(el, offset);
    if (scroll) el.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Paragraphs came, went or moved above the caret's: it is another one in order. The browser tells nothing – the
   * caret is in the same text – and the app would go on with the paragraph that has the old place now.
   */
  private followCaret() {
    const was = this.lastCaret;
    const el = was?.id ? this.blockEl(was.id) : null;
    if (!was || !el) return;
    const index = this.els().indexOf(el);
    if (index === was.index) return;
    this.lastCaret = { ...was, index };
    this.ev.caretPlace?.(index);
  }

  /** The caret in view now: a function that scrolls so that it is where it was on the screen; null = not in view. */
  private holdCaret(): (() => void) | null {
    const view = this.root.closest('.scroll');
    const el = view?.clientHeight ? this.getCaret()?.el : undefined;
    if (!view || !el || this.outOfView(el, view)) return null;
    const { top } = this.caretLine(el);
    return () => {
      const by = this.caretLine(el).top - top;
      if (by) view.scrollTop += by;
    };
  }

  /** The caret in view now: a function that scrolls to it when it is not any more; null = not in view (scrolled away from it). */
  private keepInView(): (() => void) | null {
    const view = this.root.closest('.scroll');
    const el = view?.clientHeight ? this.getCaret()?.el : undefined;
    return view && el && !this.outOfView(el, view) ? () => this.showCaret(el) : null;
  }

  /**
   * The line of the caret in `el`. An empty paragraph has no box of text to ask: it is its last line – above it
   * may be the rest of a page (the paragraph starts the next one) or a picture.
   */
  private caretLine(el: HTMLElement): { top: number; bottom: number; left: number; right: number } {
    const sel = window.getSelection();
    const rects = sel?.rangeCount ? sel.getRangeAt(0).getClientRects() : null;
    if (rects?.length) return rects[rects.length - 1];
    const { top, bottom, left } = el.getBoundingClientRect();
    const line = (parseFloat(getComputedStyle(el).lineHeight) || 16) * cssZoomOf(el);
    return { top: Math.max(top, bottom - line), bottom, left, right: left };
  }

  /**
   * How far the caret in `el` is above (negative) or below the view; 0 = in it. Less than one pixel is in it (#773):
   * at 125 % the browser rounds what it scrolls to, and a caret just brought to the edge stays a fraction over it.
   */
  private outOfView(el: HTMLElement, view: Element): number {
    const [c, v] = [this.caretLine(el), insideOf(view)];
    const by = c.top < v.top ? c.top - v.top : c.bottom > v.bottom ? c.bottom - v.bottom : 0;
    return Math.abs(by) < 1 ? 0 : by;
  }

  /** Scrolls to the caret in `el` only when it is not in view – and then no further than needed (#729). */
  private showCaret(el: HTMLElement) {
    const view = this.root.closest('.scroll');
    const known = !!view?.clientHeight;
    if (!known || this.outOfView(el, view)) el.scrollIntoView({ block: 'nearest' });
    if (!known) return;
    // (A paragraph taller than the view, or with a page break in it: its edge in view is not enough.)
    const down = this.outOfView(el, view);
    if (down) view.scrollTop += down;
    // The paper wider than the view (a large zoom, a narrow window), with a little room beside the caret.
    const [c, v] = [this.caretLine(el), insideOf(view)];
    if (c.left < v.left) view.scrollLeft += c.left - v.left - 24;
    else if (c.right > v.right) view.scrollLeft += c.right - v.right + 24;
  }

  private selectionSpansBlocks(sel: Selection): boolean {
    if (!sel.rangeCount) return false;
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    const b = this.pointFor(r.endContainer, r.endOffset);
    return !!a && !!b && a.el !== b.el;
  }

  // ------------------------------------------------------------------ undo

  private caretPos(): Caret | null {
    const c = this.getCaret();
    if (!c) return this.lastCaret;
    const lost = this.lostHere();
    return { index: this.els().indexOf(c.el), offset: c.offset, id: c.el.dataset.id, ...(lost ? { lost: lost.after ? 'after' : 'before' } : {}) };
  }

  private capture(): Snapshot {
    return { blocks: this.getBlocks(), after: null, caret: this.caretPos(), marks: this.marksNow() };
  }

  private pushUndo(s: Snapshot) {
    this.ev.beforeStep?.();
    // The step before ends where this one starts (unless it ended already – a collaborator's change).
    const top = this.undoStack[this.undoStack.length - 1];
    if (top && !top.after) {
      top.after = s.blocks;
      top.afterMarks = s.marks;
    }
    this.undoStack.push(s);
    this.historyTo(1);
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  }

  /** Checkpoint before a structural edit. */
  private record() {
    this.endBurst();
    this.pushUndo(this.capture());
  }

  /** Checkpoint for plain typing – consecutive keystrokes are grouped. */
  private typingRecord(metaId: string | null = null) {
    // Typing somewhere else (another scene's synopsis, the script) starts a step of its own.
    if (this.burstMeta !== metaId) this.endBurst();
    this.burstMeta = metaId;
    if (!this.burst) {
      this.pushUndo(this.capture());
      this.burst = true;
    }
    clearTimeout(this.burstTimer);
    this.burstTimer = window.setTimeout(() => (this.burst = false), 900);
  }

  private endBurst() {
    this.burst = false;
    this.burstMeta = null;
    clearTimeout(this.burstTimer);
  }

  /** The script of a step back; `was` = as the step had it, without what collaborators changed since. */
  private restore(s: Snapshot, was: readonly Block[]) {
    // The synopsis and colour go back too (#193): a block's meta is exactly what the snapshot had.
    for (const b of s.blocks) {
      const m = metaOfBlock(b);
      if (m) this.meta.set(b.id, m);
      else this.meta.delete(b.id);
    }
    // And the formatting (#353): exactly the step's.
    this.setAllMarks(s.blocks, s.marks);
    this.redraw(s.blocks);
    const els = this.els();
    if (s.caret && els.length) {
      const own = s.caret.id ? this.blockEl(s.caret.id) : null;
      let lost: Lost | null = own && s.caret.lost ? { el: own, after: s.caret.lost === 'after' } : null;
      // (A collaborator deleted its paragraph since: the place where it was, what is written next belongs to none of these – #839.)
      const i = own ? -1 : was.findIndex((b) => b.id === s.caret!.id);
      if (i >= 0) {
        const to = gonePlace(was.map((b) => b.id), els.map((x) => x.dataset.id ?? ''), (id) => textOf(this.blockEl(id) ?? els[0]), i, i);
        lost = { el: this.blockEl(to.el) ?? els[0], after: to.after };
      }
      const el = lost?.el ?? own ?? els[Math.max(0, Math.min(s.caret.index, els.length - 1))];
      this.focusEl(el, lost ? this.lostOffset(lost) : Math.min(s.caret.offset, textOf(el).length), false);
      this.lost = lost;
      // (A step in the part „Jen piš dál“ hides shows it first: a hidden paragraph has no place to scroll to.)
      this.lockToCaret();
      this.showCaret(el);
    }
    this.followCaret();
    this.popup.hide();
    this.changed();
  }

  // ------------------------------------------------------------------ editing ops

  private changed() {
    this.numberFootnotes();
    if (this.lockFrom !== null) this.markLock();
    // The formatting moved with the edit and drawn (#353) before anyone reads the script.
    this.syncMarks(true);
    this.ev.change();
    this.ev.format?.();
  }

  private afterEdit() {
    this.changed();
    this.updateSuggestions();
  }

  private applyType(el: HTMLElement, type: ElementType) {
    const old = this.typeOf(el);
    // An image paragraph is no type to switch to or from (#359, D-177): its picture would be lost.
    if (old === type || old === 'image' || type === 'image') return;
    let text = textOf(el);
    const c = this.getCaret();
    let caret = c && c.el === el ? c.offset : text.length;

    if (old === 'parenthetical') {
      const m = text.match(/^\s*\(([\s\S]*)\)\s*$/);
      if (m) {
        text = m[1];
        caret = Math.max(0, Math.min(caret - 1, text.length));
      }
    }
    el.dataset.type = type;
    // A cue no more: no dual dialogue mark (#350) waits for it to become one again.
    const meta = old === 'character' && el.dataset.id ? this.meta.get(el.dataset.id) : undefined;
    if (meta?.dual) {
      delete meta.dual;
      if (!hasMeta(meta)) this.meta.delete(el.dataset.id!);
    }
    if (type === 'parenthetical' && !text.trim().startsWith('(')) {
      text = `(${text})`;
      caret += 1;
    }
    this.setText(el, text);
    this.focusEl(el, Math.min(caret, text.length));
  }

  private cycleType(dir: 1 | -1) {
    const c = this.getCaret();
    if (!c) return;
    const t = this.lostHere() ? 'action' : this.typeOf(c.el);
    if (t === 'image') return; // nothing to cycle (#359, D-177) – no empty step either
    this.record();
    this.applyType(this.ownPlace() ?? c.el, (dir > 0 ? TAB_NEXT : TAB_PREV)[t]);
    this.afterEdit();
  }

  private enter() {
    this.record();
    // (Enter in the sentence whose paragraph is gone: the next one starts there, #839.)
    if (this.ownPlace()) return this.afterEdit();
    const sel = window.getSelection();
    const cut = sel && !sel.isCollapsed ? this.deleteSelection() : null;
    const c = this.getCaret();
    if (!c) return;
    const { el } = c;
    const type = this.typeOf(el);
    const text = textOf(el);

    // An image paragraph (#359, D-177): its caption is never split – Enter adds an empty action under it.
    if (type === 'image') {
      const nb = this.makeEl('action', '');
      el.after(nb);
      this.movedTogether(cut);
      this.focusEl(nb, 0);
      this.afterEdit();
      return;
    }

    // Empty element: change its type instead of adding another empty line.
    if (text.trim() === '' || (type === 'parenthetical' && isEmptyParen(text))) {
      if (type === 'parenthetical') this.setText(el, '');
      el.dataset.type = EMPTY_ENTER[type];
      this.movedTogether(cut);
      this.focusEl(el, 0);
      this.afterEdit();
      return;
    }

    // Caret at the very start: insert an empty Action above.
    if (c.offset === 0) {
      this.movedTogether(cut);
      el.before(this.makeEl('action', ''));
      this.focusEl(el, 0);
      this.afterEdit();
      return;
    }

    let before = text.slice(0, c.offset);
    let after = text.slice(c.offset);
    if (type === 'parenthetical' && after.trim() === ')') {
      before += after;
      after = '';
    }
    // The formatting (#353) goes with each part of the text.
    const spans = this.spansOf(el);
    const rest = after.replace(/^ +/, '');
    this.setText(el, before);
    this.setFm(el.dataset.id!, sliceSpans(spans, 0, before.length), before);
    const nextType = after.length ? type : ENTER_NEXT[type];
    const nb = this.makeEl(nextType, rest);
    this.setFm(nb.dataset.id!, sliceSpans(spans, text.length - rest.length, text.length), rest);
    el.after(nb);
    this.movedApart(el, text, before.length, nb, rest, cut);
    this.focusEl(nb, 0);
    this.afterEdit();
  }

  /** An element split: it keeps the first `head` characters of its `text`, `tail` has the end of it (`rest`). `cut`: a selection deleted first. */
  private movedApart(el: HTMLElement, text: string, head: number, tail: HTMLElement, rest: string, cut: Cut | null) {
    if (cut?.apart) return this.movedTogether(cut); // (nothing is left for the tail)
    const { a, at, ao, b, bt, bo } = cut ?? { a: el, at: text, ao: head, b: el, bt: text, bo: head };
    this.moved([[a, at], [b, bt]], [el, tail], [[a, 0, ao, el, 0], [b, bo, bo + head - ao, el, ao], [b, bt.length - rest.length, bt.length, tail, 0]]);
  }
  /** The end of an element joined to another one (a selection deleted, maybe something put in its place). */
  private movedTogether(cut: Cut | null) {
    if (!cut || cut.a === cut.b || !(cut.apart || cut.a.isConnected)) return;
    const { a, at, ao, b, bt, bo } = cut;
    if (cut.apart) {
      const els = [a, b].filter((el) => el.isConnected);
      const pieces: MovedPiece[] = [];
      if (a.isConnected && textOf(a).startsWith(at.slice(0, ao))) pieces.push([a, 0, ao, a, 0]);
      if (b.isConnected && textOf(b).endsWith(bt.slice(bo))) pieces.push([b, bo, bt.length, b, textOf(b).length - (bt.length - bo)]);
      return this.moved([[a, at], [b, bt]], els, pieces);
    }
    const now = textOf(a);
    const pieces: MovedPiece[] = [];
    if (now.startsWith(at.slice(0, ao))) pieces.push([a, 0, ao, a, 0]);
    if (now.endsWith(bt.slice(bo))) pieces.push([b, bo, bt.length, a, now.length - (bt.length - bo)]);
    this.moved([[a, at], [b, bt]], [a], pieces);
  }

  private softBreak() {
    this.record();
    if (this.ownPlace()) return this.afterEdit();
    const sel = window.getSelection();
    const cut = sel && !sel.isCollapsed ? this.deleteSelection() : null;
    this.insertText('\n');
    this.movedTogether(cut);
    this.afterEdit();
  }

  /** `spans`: the inserted text's own formatting (a paste, #353); none = it takes the format where it goes. */
  private insertText(text: string, spans?: Span[]) {
    const c = this.getCaret();
    if (!c) return;
    const t = textOf(c.el);
    const cur = spans ? this.spansOf(c.el) : null;
    this.setText(c.el, t.slice(0, c.offset) + text + t.slice(c.offset));
    if (cur && spans) this.setFm(c.el.dataset.id!, insertSpans(cur, t.length, c.offset, text.length, spans), textOf(c.el));
    this.setCaret(c.el, c.offset + text.length);
  }

  /** Deletes the current (possibly multi-element) selection; leaves a collapsed caret. The caller says what moved (#790). */
  private deleteSelection(): Cut | null {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    const b = this.pointFor(r.endContainer, r.endOffset);
    if (!a || !b) return null;
    const els = this.els();
    const ia = els.indexOf(a.el);
    const ib = els.indexOf(b.el);
    const head = textOf(a.el).slice(0, a.offset);
    const tail = textOf(b.el).slice(b.offset);
    if (ia !== ib && (this.typeOf(a.el) === 'image' || this.typeOf(b.el) === 'image')) return this.deleteAcrossImage(a.el, b.el, head, tail, els.slice(ia + 1, ib));
    // The formatting of what stays (#353): the start of the first element and the end of the last.
    const cut: Cut = { a: a.el, at: textOf(a.el), ao: a.offset, b: b.el, bt: textOf(b.el), bo: b.offset };
    const spans = joinSpans(sliceSpans(this.spansOf(a.el), 0, a.offset), head.length, sliceSpans(this.spansOf(b.el), b.offset, textOf(b.el).length), tail.length);
    for (let i = ia + 1; i <= ib; i++) els[i].remove();
    this.setText(a.el, head + tail);
    this.setFm(a.el.dataset.id!, spans, head + tail);
    this.focusEl(a.el, head.length, false);
    return cut;
  }

  /**
   * A selection over several elements whose first or last is an image paragraph (#359, D-177): nothing is
   * joined with it. The elements between go; the first keeps its text before the selection, the last its
   * text after it – an image paragraph whose picture is wholly selected (from its caption's start, or up to
   * its caption's end when the selection starts above it) goes whole. Nothing left: an empty action.
   */
  private deleteAcrossImage(a: HTMLElement, b: HTMLElement, head: string, tail: string, between: HTMLElement[]): Cut {
    const cut: Cut = { a, at: textOf(a), ao: head.length, b, bt: textOf(b), bo: textOf(b).length - tail.length, apart: true };
    for (const el of between) el.remove();
    const keepA = !(this.typeOf(a) === 'image' && head === '');
    const keepB = !(this.typeOf(b) === 'image' && tail === '');
    // The formatting (#353) of what stays of each.
    const bt = textOf(b);
    const fa = sliceSpans(this.spansOf(a), 0, head.length);
    const fb = sliceSpans(this.spansOf(b), bt.length - tail.length, bt.length);
    if (keepA) {
      this.setText(a, head);
      this.setFm(a.dataset.id!, fa, head);
    }
    if (keepB) {
      this.setText(b, tail);
      this.setFm(b.dataset.id!, fb, tail);
    }
    let caret: [HTMLElement, number] | null = keepA ? [a, head.length] : keepB ? [b, 0] : null;
    if (!caret) {
      const blank = this.makeEl('action', '');
      a.before(blank);
      caret = [blank, 0];
    }
    if (!keepA) a.remove();
    if (!keepB) b.remove();
    this.focusEl(caret[0], caret[1], false);
    return cut;
  }

  private mergeBackward(el: HTMLElement) {
    const prev = el.previousElementSibling as HTMLElement | null;
    if (!prev) return;
    // An image paragraph (#359, D-177) never joins another: Backspace at the start of its empty caption
    // removes it, of a caption with text (or of a paragraph after it) only moves the caret – an empty
    // paragraph after it goes.
    if (this.typeOf(el) === 'image' || this.typeOf(prev) === 'image') {
      const pt = textOf(prev);
      if (textOf(el) !== '') {
        this.focusEl(prev, pt.length);
        return;
      }
      this.record();
      el.remove();
      this.focusEl(prev, pt.length);
      this.afterEdit();
      return;
    }
    this.record();
    const text = textOf(el);
    const pt = textOf(prev);
    if (pt === '') {
      prev.remove();
      this.focusEl(el, 0);
    } else if (text === '') {
      el.remove();
      this.focusEl(prev, pt.length);
    } else {
      const spans = joinSpans(this.spansOf(prev), pt.length, this.spansOf(el), text.length);
      this.setText(prev, pt + text);
      this.setFm(prev.dataset.id!, spans, pt + text);
      el.remove();
      this.movedTogether({ a: prev, at: pt, ao: pt.length, b: el, bt: text, bo: 0 });
      this.focusEl(prev, pt.length);
    }
    this.afterEdit();
  }

  private mergeForward(el: HTMLElement) {
    const next = el.nextElementSibling as HTMLElement | null;
    if (!next) return;
    // An image paragraph never joins another (#359, D-177): Delete at the end of an empty paragraph before
    // it removes that paragraph, otherwise the caret only moves on.
    if (this.typeOf(el) === 'image' || this.typeOf(next) === 'image') {
      if (textOf(el) !== '' || this.typeOf(el) === 'image') {
        this.focusEl(next, 0);
        return;
      }
      this.record();
      el.remove();
      this.focusEl(next, 0);
      this.afterEdit();
      return;
    }
    this.record();
    const t = textOf(el);
    if (t === '') {
      el.remove();
      this.focusEl(next, 0);
    } else {
      const nt = textOf(next);
      const spans = joinSpans(this.spansOf(el), t.length, this.spansOf(next), nt.length);
      this.setText(el, t + nt);
      this.setFm(el.dataset.id!, spans, t + nt);
      next.remove();
      this.movedTogether({ a: el, at: t, ao: t.length, b: next, bt: nt, bo: 0 });
      this.focusEl(el, t.length);
    }
    this.afterEdit();
  }

  /** Repairs anything the browser's native editing may have produced – in the elements changed since the last time (#708). */
  private normalize() {
    const c = this.getCaret();
    let changed = false;
    const seen = new Set<string>();
    this.look();
    const nodes: Node[] = this.all ? Array.from(this.root.childNodes) : [...this.touched].filter((el) => el.parentNode === this.root);
    for (const node of nodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        const v = node.nodeValue ?? '';
        if (v) (node as Text).replaceWith(this.makeEl('action', v));
        else (node as Text).remove();
        changed = true;
        continue;
      }
      if (!(node instanceof HTMLElement)) {
        (node as ChildNode).remove();
        changed = true;
        continue;
      }
      let el = node;
      if (el.tagName !== 'DIV' || !el.classList.contains('el')) {
        if (el.tagName === 'BR') {
          el.remove();
          changed = true;
          continue;
        }
        const nel = this.makeEl(this.typeOf(el), flattenText(el));
        el.replaceWith(nel);
        el = nel;
        changed = true;
      }
      if (!el.dataset.id || seen.has(el.dataset.id)) el.dataset.id = uid();
      seen.add(el.dataset.id);
      if (!ELEMENT_TYPES.includes(el.dataset.type as ElementType)) el.dataset.type = 'action';
      // Spans of formatted text (#353) holding only text are the editor's own; anything else the browser put in.
      const hasForeign = Array.from(el.childNodes).some((n) => n.nodeType === Node.ELEMENT_NODE && !isOwn(n));
      if (hasForeign) {
        this.setText(el, flattenText(el));
        changed = true;
      } else if (!el.firstChild) {
        el.appendChild(document.createElement('br'));
      }
    }
    if (!this.root.children.length) {
      this.root.appendChild(this.makeEl('action', ''));
      changed = true;
    }
    // What was put right here is right: the next key starts from it.
    this.look();
    this.touched.clear();
    this.all = false;
    if (changed && c && c.el.isConnected) this.setCaret(c.el, Math.min(c.offset, textOf(c.el).length));
  }

  // ------------------------------------------------------------------ events

  private onKeyDown(e: KeyboardEvent) {
    // (Shift held for the menu of the right button is no key of a step.)
    this.heldKey = /^(?:Shift|Control|Alt|Meta)$/.test(e.key) ? null : e;
    if (e.isComposing) return;
    // Gone on by the keyboard, even where the caret can't move: the place is chosen (#839).
    if (/^(?:Arrow|Home$|End$|Page)/.test(e.key)) this.lost = null;
    if (this.popup.open && this.popup.key(e)) {
      e.preventDefault();
      return;
    }
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    // e.code is layout independent: Ctrl+1 works on Czech keyboards where the key produces "+"/"ě".
    // 0 is the tenth type – the working note (#341, D-165).
    const digit = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);
    if (mod && digit) {
      const t = ELEMENT_ORDER[(Number(digit[1]) + 9) % 10];
      if (t) {
        e.preventDefault();
        this.setTypeAtCaret(t);
        return;
      }
    }
    // Z / Y by the letter the layout types (#195: Czech QWERTZ swaps them), D-134.
    const letter = shortcutLetter(e);
    if (mod && letter === 'z') {
      e.preventDefault();
      this.stepByKey(e.shiftKey ? 'redo' : 'undo', e);
      return;
    }
    // „Jen piš dál“ (#343): Ctrl+A selects the writable part only (the browser's would start in the dimmed element).
    if (mod && letter === 'a' && !e.shiftKey && this.lockFrom !== null) {
      e.preventDefault();
      this.selectWritable();
      return;
    }
    if (mod && letter === 'y') {
      e.preventDefault();
      this.stepByKey('redo', e);
      return;
    }
    // Formatting (#353, D-175): Ctrl/⌘+B / I / U, +Shift+X strikethrough, +Shift+A highlight – letters by the layout (D-134).
    if (mod && !e.shiftKey && (letter === 'b' || letter === 'i' || letter === 'u')) {
      e.preventDefault();
      this.toggleFormat(letter === 'b' ? 'bold' : letter === 'i' ? 'italic' : 'underline');
      return;
    }
    if (mod && e.shiftKey && letter === 'x') {
      e.preventDefault();
      this.toggleFormat('strike');
      return;
    }
    if (mod && e.shiftKey && letter === 'a') {
      e.preventDefault();
      this.toggleHighlight(this.ev.highlightColor?.() ?? 'yellow');
      return;
    }
    if (e.key === 'Tab' && !mod) {
      e.preventDefault();
      if (this.mayEdit('other')) this.cycleType(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === 'Enter' && !mod) {
      e.preventDefault();
      if (!this.mayEdit(e.shiftKey || this.lostHere() ? 'insert' : 'enter')) return;
      if (e.shiftKey) this.softBreak();
      else this.enter();
    }
  }

  private onBeforeInput(e: InputEvent) {
    const t = e.inputType;
    // The browser's own undo / redo reaches the script even from outside it (#306: a dialog, a text field
    // whose own steps ran out – the page has one undo list): only with the focus in the script is it ours.
    if ((t === 'historyUndo' || t === 'historyRedo') && !this.root.contains(document.activeElement)) {
      e.preventDefault();
      return;
    }
    if (t === 'historyUndo' || t === 'historyRedo') {
      e.preventDefault();
      this.stepByKey(t === 'historyUndo' ? 'undo' : 'redo', this.heldKey ?? { repeat: false, timeStamp: e.timeStamp });
      return;
    }
    const lost = this.lostHere();
    // The text to delete is gone with its paragraph (#839): nothing of anybody else's is deleted instead.
    if (lost && t.startsWith('delete')) {
      e.preventDefault();
      return;
    }
    // „Jen piš dál“ (#343): nothing above the writable part changes (a spelling fix too – its target range).
    if (this.lockFrom !== null && !this.mayEdit(lost ? 'insert' : lockKind(t), e.getTargetRanges?.()[0] ?? null)) {
      e.preventDefault();
      return;
    }
    // Software keyboards (iPad) often send no usable keydown for Enter.
    if (t === 'insertParagraph') {
      e.preventDefault();
      this.enter();
      return;
    }
    if (t === 'insertLineBreak') {
      e.preventDefault();
      this.softBreak();
      return;
    }
    if (t.startsWith('format') || t === 'insertFromDrop' || t === 'deleteByDrag') {
      e.preventDefault();
      // The system's own B / I / U (iPad's menu, the WebView's context menu) as the editor's formatting (#353).
      const k: StyleKind | null = t === 'formatBold' ? 'bold' : t === 'formatItalic' ? 'italic' : t === 'formatUnderline' ? 'underline' : t === 'formatStrikeThrough' ? 'strike' : null;
      if (k) this.toggleFormat(k);
      return;
    }

    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && this.selectionSpansBlocks(sel)) {
      e.preventDefault();
      this.record();
      const cut = this.deleteSelection();
      const data = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
      if ((t === 'insertText' || t === 'insertReplacementText') && data) this.insertText(data);
      this.movedTogether(cut);
      this.afterEdit();
      return;
    }

    if (sel && sel.isCollapsed) {
      const c = this.getCaret();
      if (c) {
        const text = textOf(c.el);
        const back = t.startsWith('delete') && t.endsWith('Backward');
        const fwd = t.startsWith('delete') && t.endsWith('Forward');
        if (back && this.typeOf(c.el) === 'parenthetical' && isEmptyParen(text)) {
          // Backspace in "()" removes the parenthetical and returns to dialogue.
          e.preventDefault();
          this.record();
          c.el.dataset.type = 'dialogue';
          this.setText(c.el, '');
          this.focusEl(c.el, 0);
          this.afterEdit();
          return;
        }
        if (back && c.offset === 0) {
          e.preventDefault();
          this.mergeBackward(c.el);
          return;
        }
        if (fwd && c.offset >= text.length) {
          e.preventDefault();
          this.mergeForward(c.el);
          return;
        }
        if ((back || fwd) && this.deleteAcrossSplit(sel, back, t)) {
          e.preventDefault();
          return;
        }
      }
    }
    if (lost && t.startsWith('insert')) {
      this.typingRecord();
      this.ownPlace();
      if (this.smartInsert(e)) return;
      const data = e.data ?? e.dataTransfer?.getData('text/plain');
      // (What can't be stopped the browser writes at the caret, which is in the own paragraph now.)
      if (!data || e.isComposing || !e.cancelable) return;
      e.preventDefault();
      this.insertText(data);
      this.onInput();
      return;
    }
    if (sel?.isCollapsed && (this.noteInsert(e) || this.smartInsert(e))) return;
    this.typingRecord();
  }

  /**
   * „[[“ typed at the start of an empty element (#341, D-165 – Fountain's note): typed as is, then the
   * element becomes an empty working note as a step of its own – Zpět gives back the „[[“ as typed.
   */
  private noteInsert(e: InputEvent): boolean {
    if (e.inputType !== 'insertText' || e.data !== '[' || e.isComposing || this.root.contentEditable === 'false') return false;
    const c = this.getCaret();
    if (!c || this.typeOf(c.el) === 'note' || this.typeOf(c.el) === 'image' || textOf(c.el) !== '[' || c.offset !== 1) return false;
    e.preventDefault();
    this.typingRecord();
    this.insertText('[');
    this.record();
    this.applyType(c.el, 'note');
    this.setText(c.el, '');
    this.focusEl(c.el, 0);
    this.afterEdit();
    return true;
  }

  /**
   * A typed character smart typing replaces (#299): typed as is, then the replacement as a step of its
   * own – Zpět gives back the character as typed, Znovu the replacement again. False = not replaced.
   */
  private smartInsert(e: InputEvent): boolean {
    if (e.inputType !== 'insertText' || !e.data || e.isComposing || this.root.contentEditable === 'false') return false;
    const o = this.ev.smartTyping?.();
    const c = o ? this.getCaret() : null;
    if (!o || !c) return false;
    const r = smartType(textOf(c.el).slice(0, c.offset), e.data, this.typeOf(c.el), o);
    if (!r) return false;
    e.preventDefault();
    this.typingRecord();
    this.insertText(e.data);
    this.record();
    const t = textOf(c.el);
    this.setText(c.el, t.slice(0, r.from) + r.text + t.slice(c.offset + e.data.length));
    this.setCaret(c.el, r.from + r.text.length);
    this.onInput();
    return true;
  }

  /**
   * Backspace / Delete right beside the mark of a page break (#298): the browser would delete the mark
   * (which has no text) – the character (or word) beyond it is deleted instead. False = not beside a mark.
   */
  private deleteAcrossSplit(sel: Selection, back: boolean, inputType: string): boolean {
    const n = sel.focusNode;
    const o = sel.focusOffset;
    if (!n) return false;
    const isText = n.nodeType === Node.TEXT_NODE;
    const len = isText ? (n.nodeValue ?? '').length : 0;
    const host = this.blockOf(n);
    if (!host) return false;
    // Text inside a span of formatted text (#353): its neighbour beyond the span.
    const mark = back
      ? isText ? (o === 0 ? prevBefore(host, n) : null) : n.childNodes[o - 1]
      : isText ? (o === len ? nextAfter(host, n) : null) : n.childNodes[o];
    if (!isSplitMark(mark)) return false;
    const target = edgeText(back ? mark.previousSibling : mark.nextSibling, back);
    if (!target || !target.nodeValue) return false;
    const v = target.nodeValue;
    const word = inputType.includes('Word');
    let cut: number;
    if (back) {
      const m = word ? /\S*\s*$/.exec(v) : null;
      cut = m && m[0].length ? m[0].length : /[\uDC00-\uDFFF]/.test(v[v.length - 1]) && v.length > 1 ? 2 : 1;
    } else {
      const m = word ? /^\s*\S*/.exec(v) : null;
      cut = m && m[0].length ? m[0].length : /[\uD800-\uDBFF]/.test(v[0]) && v.length > 1 ? 2 : 1;
    }
    this.typingRecord();
    target.nodeValue = back ? v.slice(0, v.length - cut) : v.slice(cut);
    // The caret stays beside the mark, on the side it was.
    if (back) sel.collapse(mark.parentNode!, Array.prototype.indexOf.call(mark.parentNode!.childNodes, mark) + 1);
    else sel.collapse(mark.parentNode!, Array.prototype.indexOf.call(mark.parentNode!.childNodes, mark));
    this.onInput();
    return true;
  }

  private onInput() {
    this.normalize();
    const c = this.getCaret();
    if (c && this.typeOf(c.el) === 'action' && AUTO_SCENE.test(textOf(c.el).trim())) {
      c.el.dataset.type = 'scene';
    }
    this.changed();
    this.updateSuggestions();
  }

  private onPaste(e: ClipboardEvent) {
    e.preventDefault();
    if (!e.clipboardData?.getData('text/plain') || !this.mayEdit('insert')) return;
    const lb = this.lockIndex();
    // (The locked elements and their texts: the paste changes none, only the empty rest of a cut may leave them – #804.)
    const locked = new Map(lb >= 0 ? this.els().slice(0, lb).map((el) => [el, textOf(el)]) : []);
    const lockWas = this.lockFrom;
    this.pasteText(e);
    // „Jen piš dál“ (#343): elements pasted at the very start of the writable one went above it – they are the
    // user's new text, so it is written from the first of them.
    if (lb >= 0) {
      const el = this.els().find((x) => locked.get(x) !== textOf(x));
      if (el && el.dataset.id !== this.lockFrom) {
        const now = (this.lockFrom = el.dataset.id ||= uid());
        this.markLock();
        const lock = (id: string | null) => () => void (this.lockFrom &&= id);
        this.addSide({ undo: lock(lockWas), redo: lock(now) });
      }
    }
    // The end of a longer text may be out of view – now, or once the pages it added are drawn (#741). (Not in the stash:
    // its list has no pages, and scrolls to a new paragraph by itself.)
    const el = this.root.closest('.scroll')?.clientHeight ? this.getCaret()?.el : undefined;
    if (el) this.showCaret(el);
    this.pasted = !!el;
  }

  private pasteText(e: ClipboardEvent) {
    const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n');
    if (!text) return;
    // Formatting from the clipboard's HTML (#353, Q3): only read (markcodec.ts), put onto the pasted text.
    const runs = htmlRuns(e.clipboardData?.getData('text/html') ?? '');
    // Cut here last (#804): moved – once; a second paste of it is a copy.
    const mine = this.cutText?.live && this.cutText.text === text ? this.cutText : null;
    const back = mine ? this.freeIds(mine) : null;
    this.record();
    if (mine) {
      mine.live = false;
      this.addSide({ undo: () => void (mine.live = true), redo: () => void (mine.live = false) });
    }
    this.ownPlace();
    const sel = window.getSelection();
    // An element emptied only by the pasted-over selection is not reused for the paste (#305, G4): its
    // bindings must not move to other content (a whole scene pasted over a selected heading).
    const selected = !!sel && !sel.isCollapsed;
    const cut = selected ? this.deleteSelection() : null;
    if (mine && back?.size && this.pasteBack(mine, back, selected, cut)) return;
    // Footnotes (#359) come with the text; one id = one footnote – a pasted one whose id the script has (a
    // copy of it) gets a new one.
    const usedNotes = runs?.some((r) => r.f.fn) ? noteIds(this.marksNow().values()) : null;
    const fresh = (spans: Span[]): Span[] => (usedNotes ? renewNotes(spans, usedNotes, uid()) : spans);
    const formatOf = (texts: string[]): Span[][] => (runs ? alignRuns(runs, texts).map(fresh) : texts.map(() => []));

    const fountain = text.includes('\n') ? parseFountain(text) : null;
    let parsed = fountain?.blocks ?? [];
    const at = this.getCaret();
    // Into an image paragraph's caption (#359, D-177): one line of text – never new paragraphs inside it.
    if (at && this.typeOf(at.el) === 'image') {
      this.insertText(text.replace(/\s*\n+\s*/g, ' '));
      this.movedTogether(cut);
      this.afterEdit();
      return;
    }
    // One line „[[…]]“ (a copied working note, D-165) at the start of an element is a note, as typing „[[“
    // there makes one (into a note: its text); anywhere else, or with more on the line (ScriptNotes in
    // Fountain), it is text.
    if (!parsed.length && at && /^\s*\[\[/.test(text) && (this.typeOf(at.el) === 'note' || !textOf(at.el).slice(0, at.offset).trim())) {
      const one = parseFountain(text).blocks;
      if (one.length === 1 && one[0].type === 'note') parsed = one;
    }
    // Plain paragraphs (or notes) pasted into a working note stay in it, with their lines – never script text.
    if (at && this.typeOf(at.el) === 'note' && parsed.every((b) => b.type === 'action' || b.type === 'note')) {
      const t = parsed.some((b) => b.type === 'note') ? parsed.map((b) => b.text).join('\n\n') : text.replace(/\n{3,}/g, '\n\n');
      // A working note never has a footnote (#359) – not from a paste either.
      this.insertText(t, runs ? withoutNotes(formatOf([t])[0]) : undefined);
      this.movedTogether(cut);
      this.afterEdit();
      return;
    }
    if (!parsed.length) {
      const t = text.replace(/\n+/g, ' ');
      this.insertText(t, runs ? formatOf([t])[0] : undefined);
      this.movedTogether(cut);
      this.afterEdit();
      return;
    }
    // The pasted elements' formatting: Fountain emphasis in the text and the clipboard's HTML.
    const own = groupMarks(fountain?.textMarks);
    const html = formatOf(parsed.map((b) => b.text));
    const pastedSpans = (i: number) => {
      const spans = tidy([...(own.get(parsed[i].id) ?? []), ...html[i]], parsed[i].text.length);
      return parsed[i].type === 'note' ? withoutNotes(spans) : spans;
    };
    const c = this.getCaret();
    if (!c) return;
    const type = this.typeOf(c.el);
    const t = textOf(c.el);
    const before = t.slice(0, c.offset);
    const after = t.slice(c.offset);
    // The element pasted into stays itself – its id, which shots, beats, notes, citations and the scene
    // lock point to (#305); only the pasted text gets new elements (and the rest of a split one, like Enter).
    const reuse = !selected && before.trim() === '' && after.trim() === '' && parsed[0].type === type;
    c.el.dataset.id ||= uid();
    const nodes = parsed.slice(reuse ? 1 : 0).map((b, k) => {
      const el = this.makeEl(b.type, b.text);
      this.setFm(el.dataset.id!, pastedSpans(k + (reuse ? 1 : 0)), b.text);
      // A pasted dual dialogue (#350, Fountain „^“) stays side by side.
      if (b.dual === 1) this.meta.set(el.dataset.id!, { dual: 1 });
      return el;
    });
    let last = nodes[nodes.length - 1] ?? c.el;
    if (reuse) {
      // An empty element of the same type: the first pasted element is it.
      this.setText(c.el, parsed[0].text);
      this.setFm(c.el.dataset.id!, pastedSpans(0), parsed[0].text);
      if (parsed[0].dual === 1 && c.el.dataset.id) this.meta.set(c.el.dataset.id, { ...this.meta.get(c.el.dataset.id), dual: 1 });
      c.el.after(...nodes);
    } else last = this.putAt(c, nodes, cut);
    this.focusEl(last, textOf(last).length);
    this.afterEdit();
  }

  /** New elements at a place in an element: above it, or into it – then its end goes on under them. `keep`: an empty one stays. */
  private putAt({ el, offset }: Point, nodes: HTMLElement[], cut: Cut | null, keep = false): HTMLElement {
    const t = textOf(el);
    const before = t.slice(0, offset);
    const after = t.slice(offset);
    const cur = this.spansOf(el);
    const last = nodes[nodes.length - 1];
    if (before.trim() === '') {
      // In front of the text (or into an empty element of another type): the paste goes above it.
      el.before(...nodes);
      if (after.trim()) {
        if (before) {
          this.setText(el, after);
          this.setFm(el.dataset.id!, sliceSpans(cur, before.length, t.length), after);
        }
      } else if (!keep) el.remove();
      this.movedTogether(cut);
      return last;
    }
    this.setText(el, before);
    this.setFm(el.dataset.id!, sliceSpans(cur, 0, before.length), before);
    el.after(...nodes);
    if (after.trim()) {
      const rest = after.replace(/^ +/, '');
      const tail = this.makeEl(this.typeOf(el), rest);
      this.setFm(tail.dataset.id!, sliceSpans(cur, t.length - rest.length, t.length), rest);
      last.after(tail);
      this.movedApart(el, t, before.length, tail, rest, cut);
    } else this.movedTogether(cut);
    return last;
  }

  // ------------------------------------------------------------------ cut and pasted = moved (#804, D-286)

  /** The ids of whole paragraphs cut that may be given back: not in the script (or only on the empty rest of the cut), nor elsewhere. */
  private freeIds(c: CutText): Set<string> {
    const now = this.blockIds();
    const free = (id: string) => {
      if (c.ties && !c.ties.free(id)) return false;
      if (!now.has(id)) return true;
      // The empty rest of the cut – nobody wrote into it.
      const el = id === c.left ? this.blockEl(id) : null;
      return !!el && textOf(el) === '';
    };
    return new Set(c.parts.flatMap((x) => (x.whole && free(x.block.id) ? [x.block.id] : [])));
  }

  /**
   * What was cut here pasted: the paragraphs `back` as they were, with their ids; the rest (a part of a paragraph, one whose id
   * is taken) as new text. The empty paragraph the cut left goes with its text. False = pasted as any other text.
   */
  private pasteBack(c: CutText, back: Set<string>, selected: boolean, cut: Cut | null): boolean {
    const at = this.getCaret();
    if (!at) return false;
    // The empty rest of the cut got a text by the selection pasted over (the end of the next paragraph): it keeps it and its id.
    const rest = c.left && back.has(c.left) ? this.blockEl(c.left) : null;
    if (rest && textOf(rest) !== '') back.delete(c.left!);
    if (!back.size) return false;
    const { el } = at;
    const type = this.typeOf(el);
    const id = (el.dataset.id ||= uid());
    const own = id === c.left && back.has(id);
    const empty = textOf(el).trim() === '';
    const first = c.parts[0];
    // Into a caption or a working note: text, as any other paste.
    if (type === 'image' || (type === 'note' && !own)) return false;
    // One paragraph alone is moved to an empty one only (a new line, or one of its type); elsewhere it is text put into another.
    // (A line cut with its end goes above the paragraph it is pasted at the start of.)
    const above = c.lines && at.offset === 0 && !empty;
    if (c.parts.length === 1 && !own && !(above && !selected) && (!empty || selected || (type !== 'action' && type !== first.block.type))) return false;
    // An empty element that something points to stays, under what is pasted – or takes the first paragraph when that one is a new text (#305).
    const reuse = !own && empty && !selected && !back.has(first.block.id) && type === first.block.type;
    const keep = !own && empty && !selected && (hasMeta(this.meta.get(id) ?? {}) || !!this.ev.pointedTo?.(id));
    const left = c.left && back.has(c.left) ? this.blockEl(c.left) : null;
    const used = noteIds(this.marksNow().values());
    const pairs = new Set(dualPairs(c.parts.map((x) => x.block)).map((d) => d.mid));
    // A locked page that began with the empty rest begins with what is under it.
    const next = left && left !== el ? (left.nextElementSibling as HTMLElement | null)?.dataset.id : undefined;
    if (next) c.ties?.place(c.left!, next);
    const nodes = c.parts.map(({ block: b, spans }, i) => {
      const is = back.has(b.id);
      const stays = is && b.id === left?.dataset.id ? left : i === 0 && reuse ? el : null;
      const to = stays ?? this.makeEl(b.type, b.text, is ? b.id : uid());
      const key = to.dataset.id!;
      if (stays) {
        stays.dataset.type = b.type;
        this.setText(stays, b.text);
      }
      // The rest of the cut keeps what it has now (a synopsis a collaborator wrote there meanwhile); a new text has no ties.
      const now = is && b.id === c.left ? (this.meta.get(key) ?? (left ? {} : null)) : null;
      const m: BlockMeta = now ? { ...now } : (metaOfBlock(is ? b : { ...b, synopsis: undefined, color: undefined }) ?? {});
      if (i === 0 && reuse) Object.assign(m, this.meta.get(key));
      // Side by side (#350) with the speech it was cut with, or back in its place.
      if (b.dual === 1 && (pairs.has(i) || to === el)) m.dual = 1;
      else delete m.dual;
      if (hasMeta(m)) this.meta.set(key, m);
      else this.meta.delete(key);
      this.setFm(key, tidy(renewNotes(spans, used, uid()), b.text.length), b.text);
      this.paintImage(to);
      return to;
    });
    let last = nodes[nodes.length - 1];
    if (left && left !== el) left.remove();
    if (nodes[0] === el) el.after(...nodes.slice(1));
    else {
      last = this.putAt(at, nodes, cut, keep);
      const top = nodes[0];
      const before = (top.previousElementSibling as HTMLElement | null)?.dataset.id;
      // The right one of two speeches (#350) back under the left one.
      if (first.block.dual === 1 && first.prev && before === first.prev) this.meta.set(top.dataset.id!, { ...this.meta.get(top.dataset.id!), dual: 1 });
      if (empty && !el.isConnected) c.ties?.place(id, top.dataset.id!, true);
    }
    if (c.ties) {
      const under = (last.nextElementSibling as HTMLElement | null)?.dataset.id;
      if (under) c.ties.home(under, back);
      const side = c.ties.back(back);
      side.redo();
      this.addSide(side);
    }
    this.focusEl(last, textOf(last).length);
    this.afterEdit();
    return true;
  }

  /** The paragraph `el` (its characters `s`–`e`) as it is cut. */
  private cutPart(el: HTMLElement, s: number, e: number): CutText['parts'][number] {
    const id = (el.dataset.id ||= uid());
    const text = textOf(el);
    const spans = sliceSpans(this.spansOf(el), s, e);
    const whole = s === 0 && e === text.length;
    const prev = (el.previousElementSibling as HTMLElement | null)?.dataset.id;
    if (whole) return { block: this.blockFrom(el), spans, whole, prev };
    // (A part of a caption is only its words, the picture stays.)
    const type = this.typeOf(el);
    return { block: { id, type: type === 'image' ? 'action' : type, text: text.slice(s, e) }, spans, whole };
  }

  /** The cut being made (its step recorded, nothing taken away yet) is remembered: `text` = what the clipboard has. */
  private keepCut(text: string, parts: CutText['parts'], from: Point, left: HTMLElement | null, lines = false): CutTies | null {
    const whole = parts.filter((x) => x.whole);
    if (!whole.length) return null;
    const ties = this.ev.cutOut?.(whole.map(({ block: { id, text: t } }) => ({ id, text: t }))) ?? null;
    const c: CutText = { text: text.replace(/\r\n?/g, '\n'), live: true, parts, left: left?.dataset.id ?? null, lines, ties };
    this.cutText = c;
    // „Jen piš dál“ follows the caret: Zpět puts it to where the cut began – what comes back is writable as it was.
    const top = this.undoStack[this.undoStack.length - 1];
    if (this.lockFrom !== null && top) top.caret = { id: from.el.dataset.id, index: this.els().indexOf(from.el), offset: from.offset };
    this.addSide({
      undo: (on) => {
        c.live = false;
        ties?.cut.undo(on);
      },
      redo: (on) => {
        c.live = true;
        ties?.cut.redo(on);
      },
    });
    return ties;
  }

  /** The one paragraph whose whole text is selected (never a picture's caption). */
  private wholeSelected(sel: Selection): HTMLElement | null {
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    const b = this.pointFor(r.endContainer, r.endOffset);
    if (!a || a.el !== b?.el || this.typeOf(a.el) === 'image') return null;
    const t = textOf(a.el);
    return t.trim() && a.offset === 0 && b.offset === t.length ? a.el : null;
  }

  /** Multi-element copy/cut puts Fountain text on the clipboard, so pasting keeps element types. */
  private onCopy(e: ClipboardEvent, cut: boolean) {
    // „Jen piš dál“ (#343): a cut of locked text only copies it.
    if (cut && (this.root.contentEditable === 'false' || !this.mayEdit('other'))) cut = false;
    const sel = window.getSelection();
    // Whatever is copied now takes the place of what was cut before (#804).
    if (sel && !sel.isCollapsed) this.cutText = null;
    const one = cut && sel && !sel.isCollapsed && e.clipboardData ? this.wholeSelected(sel) : null;
    if (one && e.clipboardData) {
      const t = textOf(one);
      const note = this.typeOf(one) === 'note';
      const spans = note ? withoutNotes(this.spansOf(one)) : this.spansOf(one);
      const text = note ? toFountain(emptyMeta(), [{ id: '', type: 'note', text: t }]).trim() : t;
      e.preventDefault();
      e.clipboardData.setData('text/plain', text);
      if (spans.length) e.clipboardData.setData('text/html', toHtml([{ text: t, spans }]));
      this.record();
      this.keepCut(text, [this.cutPart(one, 0, t.length)], { el: one, offset: 0 }, one);
      this.setText(one, '');
      this.setFm(one.dataset.id!, [], '');
      this.setCaret(one, 0);
      this.afterEdit();
      return;
    }
    if (sel && !sel.isCollapsed && e.clipboardData && !this.selectionSpansBlocks(sel) && this.copyAcrossSplit(sel, e.clipboardData, cut)) {
      e.preventDefault();
      return;
    }
    if (sel && !sel.isCollapsed && e.clipboardData && !this.selectionSpansBlocks(sel) && this.copyWholeNote(sel, e.clipboardData, cut)) {
      e.preventDefault();
      return;
    }
    if (sel && !sel.isCollapsed && e.clipboardData && !this.selectionSpansBlocks(sel) && this.copyFormatted(sel, e.clipboardData, cut)) {
      e.preventDefault();
      return;
    }
    if (!sel || sel.isCollapsed || !this.selectionSpansBlocks(sel) || !e.clipboardData) return;
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    const b = this.pointFor(r.endContainer, r.endOffset);
    if (!a || !b) return;
    const els = this.els();
    const ia = els.indexOf(a.el);
    // Selected up to the start of a paragraph (whole lines): nothing of that one is copied.
    const apart = b.offset === 0 && textOf(b.el) !== '';
    const ib = els.indexOf(b.el) - (apart ? 1 : 0);
    const blocks: Block[] = [];
    const marks = new Map<string, Span[]>();
    for (let i = ia; i <= ib; i++) {
      const full = textOf(els[i]);
      const s = i === ia ? a.offset : 0;
      const x = i === ib && !apart ? b.offset : full.length;
      const blk: Block = { id: `c${i}`, type: this.typeOf(els[i]), text: full.slice(s, x) };
      // Dual dialogue (#350): „^“ when both speeches are copied.
      if (blk.type === 'character' && this.meta.get(els[i].dataset.id ?? '')?.dual === 1) blk.dual = 1;
      blocks.push(blk);
      // Formatting (#353): Fountain emphasis in the text, all of it in the HTML – footnotes (#359) too, but only
      // in the HTML (this app's paste takes them): Fountain would carry them as working notes („[[…]]“).
      marks.set(blk.id, sliceSpans(this.spansOf(els[i]), s, x));
    }
    e.preventDefault();
    const plain = new Map([...marks].map(([id, m]) => [id, m.filter((x) => x.k !== 'footnote')]));
    const text = toFountain(emptyMeta(), blocks, plain).trim();
    e.clipboardData.setData('text/plain', text);
    if ([...marks.values()].some((m) => m.length)) e.clipboardData.setData('text/html', toHtml(blocks.map((x) => ({ text: x.text, spans: marks.get(x.id) ?? [] }))));
    if (cut) {
      this.record();
      // (The end of the paragraph before, with nothing of it selected, is no part.)
      const parts = els.slice(ia, ib + 1).flatMap((el, k) => {
        const [s, x] = [k ? 0 : a.offset, el === b.el ? b.offset : textOf(el).length];
        return s && s === x ? [] : [this.cutPart(el, s, x)];
      });
      const ties = this.keepCut(text, parts, a, a.offset === 0 ? a.el : null, apart);
      const bt = textOf(b.el);
      // (Cut from a paragraph's start into another one: that one keeps its end.)
      const into = a.offset === 0 && b.offset > 0 && b.offset < bt.length && this.typeOf(b.el) !== 'image';
      if ((apart && parts.length) || into) {
        // The paragraph after the cut stays itself (#804), the one cut into keeps its start. A scene's heading stays empty –
        // all that belongs to the scene is on it.
        const cueOf = () => {
          const now = this.els();
          const i = now.indexOf(b.el);
          const pair = dualPairs(now.map((x) => ({ type: this.typeOf(x), dual: this.meta.get(x.dataset.id ?? '')?.dual }))).find((d) => d.mid === i);
          return pair && now[pair.start];
        };
        const cue = cueOf();
        const stays = a.offset > 0 || this.typeOf(a.el) === 'scene';
        if (stays) {
          const [head, spans] = [textOf(a.el).slice(0, a.offset), sliceSpans(this.spansOf(a.el), 0, a.offset)];
          this.setText(a.el, head);
          this.setFm(a.el.dataset.id!, spans, head);
        } else ties?.place(a.el.dataset.id!, (b.el.dataset.id ||= uid()));
        for (const el of els.slice(stays ? ia + 1 : ia, els.indexOf(b.el))) el.remove();
        if (into) {
          const [rest, spans] = [bt.slice(b.offset), sliceSpans(this.spansOf(b.el), b.offset, bt.length)];
          this.setText(b.el, rest);
          this.setFm(b.el.dataset.id!, spans, rest);
          this.moved([[b.el, bt]], [b.el], [[b.el, b.offset, bt.length, b.el, 0]]);
        }
        // The right one of two speeches (#350) whose left one was cut is never put beside another.
        const beside = cue && cueOf();
        const m = beside && beside !== cue ? this.meta.get(b.el.dataset.id!) : undefined;
        if (m) {
          delete m.dual;
          if (!hasMeta(m)) this.meta.delete(b.el.dataset.id!);
        }
        this.focusEl(stays ? a.el : b.el, stays ? a.offset : 0, false);
      } else {
        const gone = this.deleteSelection();
        // Nothing of the first and the last one stays: no text moved, their marks wait with their ids.
        if (a.offset > 0 || textOf(a.el) !== '' || (gone?.apart && gone.bo < gone.bt.length)) this.movedTogether(gone);
      }
      this.afterEdit();
    }
  }

  /**
   * The whole text of one working note (D-165) copied: as Fountain „[[…]]“, so pasting it at the start of an
   * element makes a note again. A part of a note is plain text.
   */
  private copyWholeNote(sel: Selection, data: DataTransfer, cut: boolean): boolean {
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    const b = this.pointFor(r.endContainer, r.endOffset);
    if (!a || !b || a.el !== b.el || this.typeOf(a.el) !== 'note') return false;
    const t = textOf(a.el);
    const [s, x] = a.offset <= b.offset ? [a.offset, b.offset] : [b.offset, a.offset];
    if (t.slice(0, s).trim() || t.slice(x).trim() || !t.trim()) return false;
    data.setData('text/plain', toFountain(emptyMeta(), [{ id: '', type: 'note', text: t }]).trim());
    // Its formatting (#353) in the HTML (a working note has no footnotes).
    const spans = withoutNotes(this.spansOf(a.el));
    if (spans.length) data.setData('text/html', toHtml([{ text: t, spans }]));
    if (cut) {
      this.record();
      this.setText(a.el, '');
      this.setCaret(a.el, 0);
      this.afterEdit();
    }
    return true;
  }

  /**
   * A selection inside one element across the mark of a page break (#298): the browser would put a line
   * break for the mark into the copied text – the element's own text is copied (and cut) instead.
   */
  private copyAcrossSplit(sel: Selection, data: DataTransfer, cut: boolean): boolean {
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    const b = this.pointFor(r.endContainer, r.endOffset);
    if (!a || !b || a.el !== b.el || !Array.from(a.el.children).some((m) => isSplitMark(m) && r.intersectsNode(m))) return false;
    const t = textOf(a.el);
    const [s, x] = a.offset <= b.offset ? [a.offset, b.offset] : [b.offset, a.offset];
    data.setData('text/plain', t.slice(s, x));
    const spans = sliceSpans(this.spansOf(a.el), s, x);
    if (spans.length) data.setData('text/html', toHtml([{ text: t.slice(s, x), spans }]));
    if (cut) {
      this.record();
      this.setText(a.el, t.slice(0, s) + t.slice(x));
      this.setCaret(a.el, s);
      this.afterEdit();
    }
    return true;
  }

  /**
   * Formatted text inside one element copied (#353): the text as it is and the HTML with its formatting (Word,
   * Docs and this app take it). False = nothing formatted in it (the browser copies).
   */
  private copyFormatted(sel: Selection, data: DataTransfer, cut: boolean): boolean {
    const r = sel.getRangeAt(0);
    const a = this.pointFor(r.startContainer, r.startOffset);
    const b = this.pointFor(r.endContainer, r.endOffset);
    if (!a || !b || a.el !== b.el) return false;
    const t = textOf(a.el);
    const [s, x] = a.offset <= b.offset ? [a.offset, b.offset] : [b.offset, a.offset];
    const spans = sliceSpans(this.spansOf(a.el), s, x);
    if (!spans.length || x <= s) return false;
    data.setData('text/plain', t.slice(s, x));
    data.setData('text/html', toHtml([{ text: t.slice(s, x), spans }]));
    if (cut) {
      this.record();
      this.setText(a.el, t.slice(0, s) + t.slice(x));
      this.setCaret(a.el, s);
      this.afterEdit();
    }
    return true;
  }

  private onSelectionChange() {
    const s = this.lockFrom !== null ? window.getSelection() : null;
    if (s && this.checkLock(s)) return;
    const c = this.getCaret();
    if (!c) return;
    if (this.lost && !this.lostHere()) this.lost = null;
    // A format switched at the caret (#353) is only for typing right there.
    if (this.pending && (this.pending.id !== c.el.dataset.id || this.pending.offset !== c.offset)) this.pending = null;
    this.ev.format?.();
    const index = this.els().indexOf(c.el);
    if (this.lastCaret && this.lastCaret.index !== index) this.endBurst();
    if (this.popup.open && (this.popup.target !== c.el || c.offset !== textOf(c.el).length)) this.popup.hide();
    this.lastCaret = { index, offset: c.offset, id: c.el.dataset.id };
    this.ev.caret(this.typeOf(c.el), index);
  }

  // ------------------------------------------------------------------ autocomplete

  private updateSuggestions() {
    const sel = window.getSelection();
    const c = this.getCaret();
    if (!c || !sel || !sel.isCollapsed) return this.popup.hide();
    const type = this.typeOf(c.el);
    const text = textOf(c.el);
    if (!SUGGEST_TYPES.includes(type) || c.offset !== text.length || text.includes('\n')) return this.popup.hide();
    const others = this.els()
      .filter((e) => e !== c.el)
      .map((e) => this.held(e));
    const { items, exact } = suggestions(type, text, others, type === 'character' ? (this.ev.knownNames?.() ?? []) : []);
    if (!items.length) return this.popup.hide();
    // On an empty element the list is only offered (no preselection), so Enter keeps its normal meaning.
    this.popup.show(c.el, items, exact || text.trim() === '', this.caretRect(c.el));
  }

  private caretRect(el: HTMLElement): DOMRect {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const rects = sel.getRangeAt(0).getClientRects();
      if (rects.length) return rects[rects.length - 1];
    }
    return el.getBoundingClientRect();
  }

  private acceptSuggestion(target: HTMLElement, value: string) {
    if (!target.isConnected) return this.popup.hide();
    this.record();
    this.setText(target, value);
    this.focusEl(target, value.length);
    this.popup.hide();
    this.afterEdit();
  }
}

/** Text of an element where nested block elements / <br> become line breaks. */
function flattenText(el: HTMLElement): string {
  let out = '';
  const walk = (n: Node) => {
    for (const ch of Array.from(n.childNodes)) {
      if (ch.nodeType === Node.TEXT_NODE) out += ch.nodeValue ?? '';
      else if (isSplitMark(ch)) continue;
      else if (ch.nodeName === 'BR') out += '\n';
      else {
        const block = /^(DIV|P|LI)$/.test(ch.nodeName);
        if (block && out && !out.endsWith('\n')) out += '\n';
        walk(ch);
      }
    }
  };
  walk(el);
  return out.replace(/\n$/, '');
}

/** What an input event does, for the lock of „Jen piš dál“ (#343). */
function lockKind(inputType: string): EditKind {
  if (inputType === 'insertParagraph') return 'enter';
  if (inputType.startsWith('insert')) return 'insert';
  if (inputType.startsWith('delete') && inputType.endsWith('Backward')) return 'deleteBackward';
  if (inputType.startsWith('delete') && inputType.endsWith('Forward')) return 'deleteForward';
  return 'other';
}
