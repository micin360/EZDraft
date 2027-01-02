import { cleanShortText, stripInvisible, clipText } from './shorttext';
import { cleanSpans, cleanTextMarks, type Span, type TextMark } from './textmarks';
import { cleanMarks, cleanWork, type ProjectWork, type WorkMark } from './workdata';
import { cleanBlockImage, cleanScriptImages, type BlockImage } from './scriptimages';
import { cleanChat, cleanChatOpts, type ChatMessage, type ChatOpts } from './chatdata';

export type ElementType = 'scene' | 'action' | 'character' | 'parenthetical' | 'dialogue' | 'transition' | 'shot' | 'general' | 'act' | 'note' | 'image';

/** Order used for Ctrl/Cmd + 1…9 and 0 (the tenth, the working note – #341, D-165). */
export const ELEMENT_ORDER: ElementType[] = ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'general', 'act', 'note'];
/**
 * Every element type a script may have: the ten above and the image paragraph (#359, D-177 – inserted, never
 * switched to, so it has no number and no button of the types).
 */
export const ELEMENT_TYPES: readonly ElementType[] = [...ELEMENT_ORDER, 'image'];

/**
 * The element types added at ELEMENTS_LEVEL (#297, D-153): an older app drops such an element (with its
 * text) when it reads the project, so a project with one is written at that level – read-only for them.
 */
export const NEW_ELEMENTS: readonly ElementType[] = ['shot', 'general', 'act'];
/** The write level of a project with a shot, general text or act break element (D-153, as D-144). */
export const ELEMENTS_LEVEL = 13;
/** Whether a project's script has an element of a type older apps drop (then its write level is ELEMENTS_LEVEL). */
export const hasNewElements = (p: Partial<Pick<Project, 'blocks'>>): boolean => !!p.blocks?.some((b) => NEW_ELEMENTS.includes(b.type));
/** Whether a project's script has a working note (#341, D-165). */
export const hasNotes = (p: Partial<Pick<Project, 'blocks'>>): boolean => !!p.blocks?.some((b) => b.type === 'note');
/**
 * A working note (#341, D-165): the writer's own paragraph in the script – never counted in the pages, the
 * words or the format check, printed only in the margin when chosen, left out of FDX and plain text.
 */
export const isNote = (b: Pick<Block, 'type'> | null | undefined): boolean => b?.type === 'note';

export const ELEMENT_LABELS: Record<ElementType, string> = {
  scene: 'Scéna',
  action: 'Akce',
  character: 'Postava',
  parenthetical: 'Poznámka',
  dialogue: 'Dialog',
  transition: 'Přechod',
  shot: 'Záběr',
  general: 'Obecný',
  act: 'Nový akt',
  note: 'Pracovní poznámka',
  image: 'Obrázek',
};

export interface Block {
  id: string;
  type: ElementType;
  text: string;
  /** Scene synopsis (only meaningful on scene headings, never printed). */
  synopsis?: string;
  /** Plot line id (only meaningful on scene headings). */
  color?: string;
  /** 1 = this cue's speech stands in the right column next to the speech before it (dual dialogue, #350, D-170). */
  dual?: 1;
  /** The picture of an image paragraph (#359, D-177; only on type `image` – its text is the caption). */
  img?: BlockImage;
}

export interface TitleMeta {
  title: string;
  credit: string;
  author: string;
  source: string;
  draftDate: string;
  contact: string;
  // Optional text fields (#344, D-168, titlepage.ts): absent = empty.
  subtitle?: string;
  /** The contact block on the right (`contact` is the left one). */
  contactR?: string;
  /** Intro pages before page 1, separated by a line „===“. */
  intro?: string;
  /** Header / footer templates: left, centre, right. */
  hdrL?: string;
  hdrC?: string;
  hdrR?: string;
  ftrL?: string;
  ftrC?: string;
  ftrR?: string;
  /** „1“ = header and footer on the script's first page too. */
  hfFirst?: string;
}

export interface PlotLine {
  id: string;
  name: string;
  color: string;
  /**
   * 1 = an entry of the derived mirror this app writes (D-132). Once the project is one list, only entries
   * without it (written by an older app, which drops the mark) can bring a line – a stale mirror never does.
   */
  m?: 1;
}

export type PageSize = 'letter' | 'a4';

// ------------------------------------------------------------------ team discussion

export interface Comment {
  id: string;
  author: string;
  text: string;
  /** ISO timestamp */
  created: string;
}

// ------------------------------------------------------------------ beat board

export type BeatKind = 'plot' | 'location' | 'character' | 'note' | 'act' | 'image';
export const BEAT_KINDS: BeatKind[] = ['plot', 'location', 'character', 'note', 'act', 'image'];
export const BEAT_KIND_LABELS: Record<BeatKind, string> = {
  plot: 'Dějový bod',
  location: 'Lokace',
  character: 'Oblouk postavy',
  note: 'Poznámka',
  act: 'Akt',
  image: 'Obrázek',
};
export const BEAT_KIND_COLORS: Record<BeatKind, string> = {
  plot: '#f5c451',
  location: '#2ec4b6',
  character: '#b18cf0',
  note: '#9a9ca8',
  act: '#3e8ef7',
  image: '#2b2d33',
};
export const BEAT_COLORS = [
  '#f5c451',
  '#f0a35e',
  '#e5484d',
  '#e66fb3',
  '#b18cf0',
  '#8e4ec6',
  '#3e8ef7',
  '#2ec4b6',
  '#46a758',
  '#9a9ca8',
  '#2b2d33',
  '#f4f4f6',
];
/**
 * Beat Board = story structure on a timeline (in minutes of runtime):
 *  - acts are consecutive sections of the timeline (Act 1 = 0–25 min …),
 *  - lanes are story lines (A-plot, B-plot, a character's arc, gameplay …),
 *  - a beat sits in a lane at `start` with a `length`.
 * The timeline view (lanes × time) and the acts view (one column per act, beats in time order)
 * are two views of the same data.
 */
export interface StoryAct {
  id: string;
  name: string;
  color: string;
  /** Length in minutes; acts follow each other without gaps. */
  length: number;
}

export interface StoryLane {
  id: string;
  name: string;
  color: string;
  /**
   * Further ids of the same line (#196, D-132): the script's plot line it was joined with (`'a'` …) and
   * lines merged into it. A scene's line (its heading's `color`) is the id or any alias of a line; the
   * first alias is what a scene of this line gets written (old ids are never rewritten). Absent = none.
   */
  aka?: string[];
}

export interface Beat {
  id: string;
  title: string;
  text: string;
  /** Own colour; empty = the lane's colour. */
  color: string;
  laneId: string;
  /** Position on the timeline (minutes from the start). */
  start: number;
  /** Duration in minutes. */
  length: number;
  /** data: URL of an embedded (downscaled) image */
  image?: string;
  /** Linked scene (scene heading block id) */
  sceneId?: string;
  comments: Comment[];
}

/** `treatment` (#268): the acts, sequences and synopses as prose (read only); older versions read it as the timeline. */
export type BeatBoardMode = 'timeline' | 'acts' | 'canvas' | 'treatment';

/**
 * Card type of a beat (Scéna / Poznámka / Dějový zlom), shown in every view as an icon and a shape;
 * colour stays with lanes. Stored outside the beat (`BeatCanvas.type`) and never in a `kind` field –
 * `kind` marks beats of the old freeform canvas (see migrateLegacyBoard).
 */
export type CardType = 'scene' | 'note' | 'turn';
export const CARD_TYPES: CardType[] = ['scene', 'note', 'turn'];
export const CARD_TYPE_LABELS: Record<CardType, string> = { scene: 'Scéna', note: 'Poznámka', turn: 'Dějový zlom' };
/** Type of every card without a stored type (all beats made before the canvas). Never stored. */
export const DEFAULT_CARD_TYPE: CardType = 'scene';
/** Canvas coordinates are whole numbers within ±CANVAS_LIMIT (world pixels). */
export const CANVAS_LIMIT = 1_000_000;

export interface CanvasPos {
  x: number;
  y: number;
}

/**
 * Canvas data of the Beat Board (synchronised, saved with the project). Kept apart from the beats,
 * so moving a card, editing its text and changing its type never overwrite each other.
 * A section that is `undefined` is UNKNOWN (the file was last saved by an app version without the
 * canvas): nothing in it is deleted on its behalf. `{}` means known and empty.
 */
export interface BeatCanvas {
  /** Beat id -> position. A beat without one is laid out automatically when shown (never written). */
  pos?: Record<string, CanvasPos>;
  /** Beat id -> card type; only values other than DEFAULT_CARD_TYPE. Unknown well-formed values are kept. */
  type?: Record<string, string>;
  /** Link id -> causal link between cards (stage 2, D-111; see links.ts). */
  links?: Record<string, CanvasLink>;
  /**
   * Beat id -> further scenes of the card besides `Beat.sceneId` (stage 3, D-112; see beatscenes.ts).
   * Apart from the beat, so an app version that doesn't know them never drops them with a beat edit.
   */
  scenes?: Record<string, string[]>;
  /**
   * Beat id -> the card's place in the story's chronology (#167, D-119; see chrono.ts). Apart from the
   * beat for the same reason as `scenes`.
   */
  chrono?: Record<string, ChronoEntry>;
  /**
   * Sequence id -> a named section of an act (#253, D-142; see sequences.ts). Apart from the acts, so an
   * app version that doesn't know them never drops them with an act edit.
   */
  seq?: Record<string, SeqEntry>;
  /**
   * Beat id -> the card's tags (#256, D-143; see beattags.ts): further story lines, characters and places
   * of the Bible, story value and structural role. Apart from the beat for the same reason as `scenes`.
   */
  tags?: Record<string, BeatTags>;
  /**
   * `c:<beat id>` / `a:<act id>` / `q:<sequence id>` -> who the card, act or sequence is assigned to and its
   * status (#348, D-174; see workdata.ts). Only for items that exist, as the tags.
   */
  work?: Record<string, WorkMark>;
}

/**
 * Tags of a card (D-143): `l` further story lines (lane ids; the main one stays `Beat.laneId`), `e` Bible
 * characters and places (entity ids), `v` the story value's charge ('+', '-', '+-' mixed), `r` the structural role (a
 * key of STORY_ROLES; unknown well-formed keys are kept). Every field is optional; an empty record is not stored.
 */
export interface BeatTags {
  l?: string[];
  e?: string[];
  v?: StoryValue;
  r?: string;
}

/**
 * A sequence (D-142): a named section of act `a`, `s` minutes from the act's start, `l` minutes long,
 * `n` its name (at most SEQ_NAME_MAX characters; missing = no name). Anchored to the act, so resizing,
 * adding or moving acts never rewrites it.
 */
export interface SeqEntry {
  a: string;
  s: number;
  l: number;
  n?: string;
}

/** A card in the chronology (D-119): `o` fractional order key, `l` optional label („Den 3 · ráno“). */
export interface ChronoEntry {
  o: string;
  l?: string;
}

/**
 * Causal link (D-111): `f` cause / setup, `t` effect / payoff (missing = an open setup), `k` kind
 * (missing = cause -> effect, 'setup' = setup -> payoff; unknown well-formed kinds are kept),
 * `l` label (at most LINK_LABEL_MAX characters).
 */
export interface CanvasLink {
  f: string;
  t?: string;
  k?: string;
  l?: string;
}

/** Pan / zoom of the canvas: screen = world * zoom + (x, y). */
export interface CanvasView {
  x: number;
  y: number;
  zoom: number;
}

export interface BeatBoardData {
  acts: StoryAct[];
  lanes: StoryLane[];
  beats: Beat[];
  canvas: BeatCanvas;
  /** Local view settings (not synchronised). */
  view: { mode: BeatBoardMode; zoom: number; canvas?: CanvasView };
}

export const LANE_COLORS = ['#3e8ef7', '#e5484d', '#b18cf0', '#2ec4b6', '#f5a524', '#46a758', '#e66fb3', '#9a9ca8'];
export const ACT_COLORS = ['#3e63dd', '#8e4ec6', '#d6409f', '#e5734d', '#12a594', '#46a758'];

/**
 * Default structure: 3 acts (25 / 50 / 25 min) and three lanes. The ids are fixed on purpose –
 * two devices that create / convert the same project independently end up with identical data.
 */
export function emptyBoard(kind: 'film' | 'game' = 'film'): BeatBoardData {
  const lanes =
    kind === 'game'
      ? [
          { id: 'lane1', name: 'Příběh', color: LANE_COLORS[0] },
          { id: 'lane2', name: 'Gameplay', color: LANE_COLORS[3] },
          { id: 'lane3', name: 'Postavy', color: LANE_COLORS[2] },
        ]
      : [
          { id: 'lane1', name: 'A-linka', color: LANE_COLORS[0] },
          { id: 'lane2', name: 'B-linka', color: LANE_COLORS[1] },
          { id: 'lane3', name: 'Postavy', color: LANE_COLORS[2] },
        ];
  return {
    acts: [
      { id: 'act1', name: 'Akt 1', color: ACT_COLORS[0], length: 25 },
      { id: 'act2', name: 'Akt 2', color: ACT_COLORS[1], length: 50 },
      { id: 'act3', name: 'Akt 3', color: ACT_COLORS[2], length: 25 },
    ],
    lanes,
    beats: [],
    canvas: { pos: {}, type: {}, links: {}, scenes: {}, chrono: {}, seq: {}, tags: {}, work: {} },
    view: { mode: 'timeline', zoom: 0 },
  };
}

// ------------------------------------------------------------------ ScriptNotes

export interface NoteTag {
  id: string;
  name: string;
  color: string;
}

export interface ScriptNote {
  id: string;
  /** Element the note is anchored to (ids survive edits, saves and new drafts). */
  blockId: string;
  start: number;
  end: number;
  /** Flagged text at the time the note was made. */
  quote: string;
  tag: string;
  text: string;
  author: string;
  created: string;
  /** Draft / revision label the note was made in. */
  draft: string;
  resolved: boolean;
  replies: Comment[];
}

export const DEFAULT_NOTE_TAGS: NoteTag[] = [
  { id: 'tdialog', name: 'Dialog', color: '#3e8ef7' },
  { id: 'tstructure', name: 'Struktura', color: '#f5a524' },
  { id: 'tcharacter', name: 'Postava', color: '#b18cf0' },
  { id: 'tgameplay', name: 'Gameplay', color: '#46a758' },
  { id: 'tquestion', name: 'Otázka', color: '#e66fb3' },
  { id: 'tfix', name: 'Opravit', color: '#e5484d' },
];

// ------------------------------------------------------------------ revisions (colored pages)

/** A revision colour: its name, the paper of its pages and the mark (asterisks, underline) in the text. */
export interface RevColor {
  name: string;
  paper: string;
  mark: string;
}

/**
 * The order of revision colours before D-169 (White → Blue → Yellow → Green → Pink → Gold → Salmon): only
 * for a revision whose colour was chosen by its name (an FDX import, #301) and never stored – its colour stays.
 */
export const LEGACY_REVISION_COLORS: RevColor[] = [
  { name: 'Bílá', paper: '#ffffff', mark: '#8b8d98' },
  { name: 'Modrá', paper: '#dbe9ff', mark: '#3e8ef7' },
  { name: 'Žlutá', paper: '#fff6c2', mark: '#d4a20a' },
  { name: 'Zelená', paper: '#dcf5dc', mark: '#30a46c' },
  { name: 'Růžová', paper: '#ffe0ef', mark: '#d6409f' },
  { name: 'Zlatá', paper: '#f9e3a6', mark: '#b8860b' },
  { name: 'Lososová', paper: '#ffd9c7', mark: '#e5734d' },
];

/**
 * The industry (WGA) order of revision colours (D-169): White (the original draft) → Blue → Pink → Yellow →
 * Green → Goldenrod → Buff → Salmon → Cherry, then „Bílá 2“ … The default of a project's colour list.
 */
export const REVISION_COLORS: RevColor[] = [
  { name: 'Bílá', paper: '#ffffff', mark: '#8b8d98' },
  { name: 'Modrá', paper: '#dbe9ff', mark: '#3e8ef7' },
  { name: 'Růžová', paper: '#ffe0ef', mark: '#d6409f' },
  { name: 'Žlutá', paper: '#fff6c2', mark: '#d4a20a' },
  { name: 'Zelená', paper: '#dcf5dc', mark: '#30a46c' },
  { name: 'Zlatá', paper: '#f9e3a6', mark: '#b8860b' },
  { name: 'Béžová', paper: '#f3e6cc', mark: '#a0784a' },
  { name: 'Lososová', paper: '#ffd9c7', mark: '#e5734d' },
  { name: 'Třešňová', paper: '#ffccd5', mark: '#c9183f' },
];

export interface Revision {
  id: string;
  /** Place in the colour order when it was started (1 = the first revision; wraps around for „Modrá 2“). */
  colorIndex: number;
  /** e.g. "Modrá" or "Modrá 2" */
  name: string;
  /** ISO date when the revision was started */
  date: string;
  locked: boolean;
  /**
   * Its own colour (D-169): set when it is started or the revisions are changed. Absent (a revision of an
   * app before D-169) = by its place in the project's colour list (`revisions.ts` revisionLook).
   */
  color?: RevColor;
}

/** Revised text in one element: [start, end, revisionId] ranges, plus a whole-line mark for deletions. */
export interface BlockRevision {
  m: [number, number, string][];
  l?: string;
}

export interface RevisionState {
  /** Revisions Mode on: new / edited text is attributed to the current revision. */
  active: boolean;
  current: string | null;
  list: Revision[];
  marks: Record<string, BlockRevision>;
  /** The project's ordered colour list (D-169); absent = REVISION_COLORS. The first is the original draft. */
  palette?: RevColor[];
}

export function emptyRevisions(): RevisionState {
  return { active: false, current: null, list: [], marks: {} };
}

/** At most this many colours in a project's list (D-169). */
export const REV_PALETTE_MAX = 20;
/** A colour's name: at most this many characters. */
export const REV_COLOR_NAME_MAX = 40;

/** A valid revision colour or null (also from collaborators). Idempotent. */
export function cleanRevColor(v: unknown): RevColor | null {
  if (!isObj(v)) return null;
  const paper = cleanColor(v.paper);
  const mark = cleanColor(v.mark);
  const name = cleanShortText(txt(v.name), REV_COLOR_NAME_MAX);
  return paper && mark && name ? { name, paper, mark } : null;
}

/** A valid colour list (at least 2 colours, at most REV_PALETTE_MAX) or undefined = the default. */
export function cleanRevPalette(v: unknown): RevColor[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.map(cleanRevColor).filter((c): c is RevColor => !!c).slice(0, REV_PALETTE_MAX);
  return out.length >= 2 ? out : undefined;
}

// ------------------------------------------------------------------ locked pages (D-169)

/**
 * Where a locked page starts (D-169): the element (`b`) and the offset in it (`o`, > 0 when the page starts
 * inside a paragraph or a speech's dialogue), with the page's number then (`p`).
 */
export interface PageAnchor {
  b: string;
  o: number;
  p: number;
}

/** Locked pages: their numbers stay, new material makes A-pages (12A), removed pages join (11–12). */
export interface PageLock {
  pages: PageAnchor[];
}

/** At most this many locked pages (a hostile file never makes pagination slow). */
export const PAGE_LOCK_MAX = 5000;

/** A valid page lock or undefined (unlocked). Pages in increasing order of their numbers. Idempotent. */
export function cleanPageLock(v: unknown): PageLock | undefined {
  if (!isObj(v) || !Array.isArray(v.pages)) return undefined;
  const pages: PageAnchor[] = [];
  let last = 0;
  for (const a of v.pages.slice(0, PAGE_LOCK_MAX)) {
    if (!isObj(a)) continue;
    const b = str(a.b);
    const p = a.p;
    const o = a.o;
    if (!b || typeof p !== 'number' || !Number.isInteger(p) || p <= last) continue;
    pages.push({ b, o: typeof o === 'number' && Number.isInteger(o) && o > 0 ? o : 0, p });
    last = p;
  }
  return pages.length ? { pages } : undefined;
}

// ------------------------------------------------------------------ script lock (scene numbers)

export interface SceneLock {
  locked: boolean;
  /** scene heading block id -> frozen scene number ("12", "12A", "A1") */
  numbers: Record<string, string>;
}

// ------------------------------------------------------------------ Project Bible

export type BibleKind = 'character' | 'location' | 'prop';
export const BIBLE_KINDS: BibleKind[] = ['character', 'location', 'prop'];

export interface BibleEntity {
  id: string;
  kind: BibleKind;
  name: string;
  description: string;
  category: string;
  /** Other spellings used in the script (e.g. "PETŘÍK" for Petr) – used for auto-detection. */
  aliases: string[];
  /** Downscaled images as data: URLs; the first one is the avatar / main picture. */
  images: string[];
  /** Daily rate for the budget (characters = actor's fee, locations = rental); multiplied by shooting days. */
  dayRate?: number;
  /** Category of the scene breakdown (D-171): a built-in id or a project's own (`bible.cats`); missing = from the kind and `category`. */
  bd?: string;
  /** A season's character / place in an episode (#361, D-180): the season's item id; its texts and images come from the season. */
  src?: string;
  updatedAt: number;
}

/** Tagged text in the script (D-171): anchored like a citation – element id, offsets and the tagged text. */
export interface BreakdownMark {
  id: string;
  blockId: string;
  start: number;
  end: number;
  quote: string;
  entityId: string;
}
/** A project's own category of the scene breakdown (D-171). */
export interface BreakdownCat {
  id: string;
  name: string;
}
export const BD_MARKS_MAX = 3000;
/** Read back (a file, the shared document, a merge of two devices adds both sides' marks): never cut at the cap of adding. */
export const BD_MARKS_READ_MAX = 20000;
export const BD_CATS_READ_MAX = 200;
export const BD_CATS_MAX = 40;
export const BD_CAT_NAME_MAX = 40;

export type Character = BibleEntity & { kind: 'character' };
export type Location = BibleEntity & { kind: 'location' };
export type Prop = BibleEntity & { kind: 'prop' };

/** Assignment of a Bible entity to a scene (scene = id of its heading element). */
export interface SceneEntityLink {
  id: string;
  sceneId: string;
  entityId: string;
  note: string;
}

export interface ProjectBible {
  entities: BibleEntity[];
  links: SceneEntityLink[];
  /** Tagged text of the scene breakdown (D-171); missing = none. */
  marks?: BreakdownMark[];
  /** The project's own breakdown categories (D-171); missing = none. */
  cats?: BreakdownCat[];
}

export const emptyBible = (): ProjectBible => ({ entities: [], links: [] });

// ------------------------------------------------------------------ Shooting Schedule (stripboard)

/** System banners between strips. "Konec dne" is drawn automatically at the end of every day. */
export type BannerKind = 'lunch' | 'move' | 'end' | 'note';
export const BANNER_KINDS: BannerKind[] = ['lunch', 'move', 'end', 'note'];

/** One strip of the stripboard: a scene, or a banner (lunch, company move, note). */
export interface StripItem {
  id: string;
  /** Scene = id of its heading element (scene strips only). */
  sceneId?: string;
  isBanner?: boolean;
  bannerKind?: BannerKind;
  /** Banner text (e.g. "Oběd 12:30", "Přesun do lesa"). */
  label?: string;
  /** Manual scene length in 1/8 pages; empty = calculated from the script. */
  pageCountEighths?: number;
  /**
   * Position within the day for synchronisation: a moved strip gets a value between its new
   * neighbours, so a move never rewrites other strips (concurrent moves don't overwrite each other).
   */
  rank?: number;
}

export interface ShootingDay {
  id: string;
  /** ISO date "2026-11-20" (may be empty). */
  date: string;
  /** Short note for the day (main location, unit …). */
  title: string;
  /** Crew call time "07:00" (may be empty). */
  callTime: string;
  /** Notes for the call sheet: weather, parking, safety … */
  notes: string;
  items: StripItem[];
}

export interface ShootingSchedule {
  days: ShootingDay[];
}

export const emptySchedule = (): ShootingSchedule => ({ days: [] });

// ------------------------------------------------------------------ Production Budget

export type BudgetCategoryId = 'atl' | 'cast' | 'crew' | 'wardrobe' | 'locations' | 'equipment' | 'post';

export interface BudgetCategory {
  id: BudgetCategoryId;
  name: string;
  hint: string;
}

export const BUDGET_CATEGORIES: BudgetCategory[] = [
  { id: 'atl', name: 'Above-the-line', hint: 'Práva, scénář, režie, produkce, hlavní tvůrci' },
  { id: 'cast', name: 'Herci (Cast)', hint: 'Honoráře herců, komparz, dabing' },
  { id: 'crew', name: 'Štáb (Crew)', hint: 'Kamera, zvuk, světla, produkce …' },
  { id: 'wardrobe', name: 'Kostýmy a masky', hint: 'Kostýmy, masky, účesy, maskéři a kostyméři' },
  { id: 'locations', name: 'Lokace', hint: 'Pronájmy, povolení, doprava, catering' },
  { id: 'equipment', name: 'Technika', hint: 'Kamery, světla, grip, rekvizity, vozidla' },
  { id: 'post', name: 'Postprodukce', hint: 'Střih, barvy, zvuk, VFX, hudba' },
];

export type BudgetUnit = 'flat' | 'day' | 'week' | 'hour' | 'piece';
export const BUDGET_UNITS: Record<BudgetUnit, string> = { flat: 'paušál', day: 'den', week: 'týden', hour: 'hodina', piece: 'kus' };

export type Currency = 'CZK' | 'EUR' | 'USD';
export const CURRENCIES: Currency[] = ['CZK', 'EUR', 'USD'];

export interface BudgetItem {
  id: string;
  category: BudgetCategoryId;
  description: string;
  unit: BudgetUnit;
  quantity: number;
  rate: number;
  /** Quantity = number of shooting days in the schedule (recomputed when days change). */
  perShootDay?: boolean;
  note: string;
}

export interface ProjectBudget {
  currency: Currency;
  items: BudgetItem[];
}

export const emptyBudget = (): ProjectBudget => ({ currency: 'CZK', items: [] });

// ------------------------------------------------------------------ project

export interface Project {
  format: 'aidraft';
  version: 1;
  meta: TitleMeta;
  plotLines: PlotLine[];
  pageSize: PageSize;
  blocks: Block[];
  beatBoard: BeatBoardData;
  noteTags: NoteTag[];
  notes: ScriptNote[];
  revisions: RevisionState;
  sceneLock: SceneLock;
  /** The project is shared live: id of its temporary copy in Firestore + the owner's uid. */
  share?: { pid: string; owner: string };
  /**
   * Revision stamp: last change (Unix ms) and incremental version, bumped on every save; `lv` = the
   * level of the app that wrote it (D-098, `src/caps.ts`; missing = an app before levels). `id` = this
   * save's own id `<writer>.<n>`, `anc` = for each writer the last of its saves the version comes from (#554,
   * a version vector – `nextRev`, at most REV_ANC_MAX writers): whether a version follows another one or went
   * its own way (missing = not known).
   */
  rev?: { updatedAt: number; version: number; lv?: number; rw?: number; id?: string; anc?: Record<string, number> };
  /** Characters, locations and props with their scene assignments. */
  bible: ProjectBible;
  /** Shooting days with their strips (scenes not in any day are in the "bank"). */
  schedule: ShootingSchedule;
  /** Production budget (items; characters / locations with a day rate are added automatically). */
  budget: ProjectBudget;
  /**
   * Places where a merge kept both versions (D-036, D-037): open → resolved → gone, never back.
   * Absent = none (older files have no such section). Synchronised as `conflicts` / `cres` / `cgone`.
   */
  mergeConflicts?: MergeConflict[];
  /**
   * Shot list of the scenes (#271, D-144). Absent = unknown (a file of an app before shots): its absence
   * never deletes anything (sync, merge). Synchronised as `shots` (+ `shotimg` for split images).
   */
  shots?: Shot[];
  /** Project options of the shot list (#271): absent = defaults (shots of a deleted scene are kept). */
  shotOpts?: ShotOpts;
  /**
   * Colours of the script (#278, D-147): heading rules and characters' own colours. Absent = unknown (a
   * file of an app before colours): its absence never deletes anything (sync, merge).
   */
  scriptColors?: ScriptColors;
  /**
   * Target page count and the layout fitted to it (#281, D-148). Absent = no target, the standard layout.
   * Synchronised as `f/pageLayout`.
   */
  pageLayout?: PageLayout;
  /**
   * Research notes, sources and citations in the script (#284, D-149). Absent = unknown (a file of an app
   * before research): its absence never deletes anything (sync, merge). Synchronised as `rnote`, `rref`,
   * `rcite` and `f/rstyle`.
   */
  research?: ProjectResearch;
  /** Locked pages (#345, D-169). Absent = unlocked. Synchronised as `f/pageLock`. */
  pageLock?: PageLock;
  /**
   * Formatting of the script's text (#353, D-175): bold, italic, underline, strikethrough and highlights as
   * ranges of an element's text – the text itself stays plain. Absent = none. Synchronised as formatting of
   * the elements' shared texts (engine.ts).
   */
  textMarks?: TextMark[];
  /**
   * Statuses, marks of the script and its scenes and the task list (#348, D-174; see workdata.ts). Absent =
   * unknown (a file from before it): its absence never deletes anything (sync, merge). Synchronised as
   * `wst`, `wmark`, `wtask` and their places `word`.
   */
  work?: ProjectWork;
  /**
   * Alternate versions of script paragraphs (#346, D-172). Absent = unknown (an older file): its absence never
   * deletes anything (sync, merge). Synchronised as `alt`.
   */
  alts?: Alt[];
  /**
   * The pictures of the script's image paragraphs by content address (#359, D-177; scriptimages.ts): each
   * once, only those the script shows when saved. Absent = none. Synchronised in `img/<address>` (D-084).
   */
  scriptImages?: Record<string, string>;
  /**
   * The stash of discarded material and omitted scenes (#355, D-173). Absent = unknown (an older file): its
   * absence never deletes anything (sync, merge). Synchronised as `stash` (items) and `sblk` (paragraphs).
   */
  stash?: ProjectStash;
  /**
   * This project is a branch of another one (#358, D-179): which branch, of what, and the main version's content
   * when it was made (the base of a merge back). Local to the file, never synchronised (as `share`).
   */
  branch?: BranchLink;
  /**
   * The branches made of this project and their state (#358, D-179). Absent = unknown (an older file): its absence
   * never deletes anything (sync, merge). Synchronised as `brn`. Where their files are is on the device only.
   */
  branches?: BranchRecord[];
  /**
   * This file is a TV season (#361, D-180; see season.ts): its Beat Board's acts are the episodes. Absent = an
   * ordinary project. Synchronised as `f/season`, `sep` and `scard`.
   */
  season?: SeasonData;
  /** This project is an episode of a season (#361, D-180). Absent = none. Synchronised as `f/episode` and `ecard`. */
  episode?: EpisodeLink;
  /**
   * Translations of the script's paragraphs (#360, D-181; see translation.ts): one record per paragraph and
   * language. Absent = unknown (an older file): its absence never deletes anything (sync, merge). Synchronised as `tr`.
   */
  translations?: Translation[];
  /**
   * The project's chat (#357, D-182; see chatdata.ts), oldest first. Absent = unknown (an older file): its absence
   * never deletes anything (sync, merge). Synchronised as `chat`.
   */
  chat?: ChatMessage[];
  /** Options of the chat (the weekly progress report – D-182). Absent = off. Synchronised as `f/chatOpts`. */
  chatOpts?: ChatOpts;
}

// ------------------------------------------------------------------ page layout (#281, D-148; see pagelayout.ts)

/** The vertical geometry of a script page: top / bottom margin (inches) and line spacing (lines per inch). */
export interface PageGeometry {
  top: number;
  bottom: number;
  lpi: number;
}

/** The industry standard: 1" margins, 6 lines per inch (Courier 12 pt). */
export const STANDARD_GEOMETRY: Readonly<PageGeometry> = { top: 1, bottom: 1, lpi: 6 };

/** The safe limits of a fitted layout (D-148: ± 5 % line spacing) and their steps. */
export const LAYOUT_LIMITS = {
  top: [0.75, 1.25],
  bottom: [0.5, 1.25],
  lpi: [5.7, 6.3],
} as const satisfies Record<keyof PageGeometry, readonly [number, number]>;
export const MARGIN_STEP = 1 / 16;
export const LPI_STEP = 0.05;
export const TARGET_MAX = 999;

/**
 * A project's target page count (`target`, none = no target) and the geometry fitted to it. `std`: the
 * project keeps the standard layout (Nastavení) – the geometry is kept but not used.
 */
export interface PageLayout extends PageGeometry {
  target?: number;
  std?: true;
  /** Full-width lines of 61 characters – the „Modern“ preset (#298); absent = Standard, 60. */
  width?: 61;
  /** Paragraphs may break between any two lines (#298); absent = only at the end of a sentence. */
  breakAnywhere?: true;
  /** A dual dialogue may break across pages, each column with (MORE) / (CONT'D) (#350, D-170); absent = kept whole. */
  splitDual?: true;
  /** The format template of the script (#356, D-178, scriptformats.ts) other than a film; absent = a film (US or EU by the paper). */
  format?: StoredFormat;
}

/** The format templates kept in `pageLayout.format` (#356): the films are told apart by the paper alone. */
export const STORED_FORMATS = ['play', 'playcz'] as const;
export type StoredFormat = (typeof STORED_FORMATS)[number];

const snap = (v: unknown, [lo, hi]: readonly [number, number], step: number, dflt: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return dflt;
  const x = Math.min(hi, Math.max(lo, v));
  return Math.round(Math.round(x / step) * step * 10000) / 10000;
};

/** A page layout as read from a file / the shared document: within the limits, on the steps; nothing beyond the defaults = none. */
export function cleanPageLayout(raw: unknown): PageLayout | undefined {
  if (!isObj(raw)) return undefined;
  const out: PageLayout = {
    top: snap(raw.top, LAYOUT_LIMITS.top, MARGIN_STEP, STANDARD_GEOMETRY.top),
    bottom: snap(raw.bottom, LAYOUT_LIMITS.bottom, MARGIN_STEP, STANDARD_GEOMETRY.bottom),
    lpi: snap(raw.lpi, LAYOUT_LIMITS.lpi, LPI_STEP, STANDARD_GEOMETRY.lpi),
  };
  const t = raw.target;
  if (typeof t === 'number' && Number.isInteger(t) && t >= 1 && t <= TARGET_MAX) out.target = t;
  if (raw.std === true) out.std = true;
  if (raw.width === 61) out.width = 61;
  if (raw.breakAnywhere === true) out.breakAnywhere = true;
  if (raw.splitDual === true) out.splitDual = true;
  if ((STORED_FORMATS as readonly unknown[]).includes(raw.format)) out.format = raw.format as StoredFormat;
  return out.target === undefined && !out.std && !out.width && !out.breakAnywhere && !out.splitDual && !out.format && isStandardGeometry(out) ? undefined : out;
}

export const isStandardGeometry = (g: PageGeometry): boolean =>
  g.top === STANDARD_GEOMETRY.top && g.bottom === STANDARD_GEOMETRY.bottom && g.lpi === STANDARD_GEOMETRY.lpi;

/** The geometry the project's pages use: its fitted one unless it keeps the standard (none = standard). */
export function pageGeometry(p: Pick<Project, 'pageLayout'>): PageGeometry | undefined {
  // Read through the validation (G4): a value set past it (a conflict's „Použít druhou“) never breaks the pages.
  const l = cleanPageLayout(p.pageLayout);
  return l && !l.std && !isStandardGeometry(l) ? { top: l.top, bottom: l.bottom, lpi: l.lpi } : undefined;
}

// ------------------------------------------------------------------ shot list (#271, D-144; see shots.ts)

/** One shot of a scene. `size` / `angle`: a key of SHOT_SIZES / SHOT_ANGLES, '' = none (a newer app's key is kept). */
export interface Shot {
  id: string;
  /** The scene = id of its heading element (a scene that is gone: the shot is „bez scény“). */
  sceneId: string;
  /** Free name next to the automatic number („Příjezd auta“). */
  name: string;
  size: string;
  angle: string;
  /** Camera movement – free text with suggestions. */
  move: string;
  description: string;
  /** Downscaled image (data: URL) for the storyboard. */
  image?: string;
}

/** `orphans: 'delete'` = deleting a scene deletes its shots in the same step (default: kept „bez scény“). */
export interface ShotOpts {
  orphans?: 'delete';
}

export const SHOT_SIZES: readonly { id: string; label: string; hint: string }[] = [
  { id: 'ecu', label: 'ECU', hint: 'Detail (extreme close-up)' },
  { id: 'cu', label: 'CU', hint: 'Velký celek tváře (close-up)' },
  { id: 'mcu', label: 'MCU', hint: 'Přiblížený polodetail (medium close-up)' },
  { id: 'ms', label: 'MS', hint: 'Polocelek (medium shot)' },
  { id: 'ws', label: 'WS', hint: 'Celek (wide shot)' },
  { id: 'ews', label: 'EWS', hint: 'Velký celek (extreme wide shot)' },
];
export const SHOT_ANGLES: readonly { id: string; label: string }[] = [
  { id: 'eye', label: 'Úroveň očí (eye level)' },
  { id: 'shoulder', label: 'Úroveň ramen (shoulder level)' },
  { id: 'hip', label: 'Úroveň boků (hip level)' },
  { id: 'knee', label: 'Úroveň kolen (knee level)' },
  { id: 'ground', label: 'Úroveň země (ground level)' },
  { id: 'high', label: 'Horní pohled (high angle)' },
  { id: 'low', label: 'Spodní pohled (low angle)' },
  { id: 'drone', label: 'Dron (aerial)' },
];
/** At most this many shots a project keeps; names and movements at most this long (D-144). */
export const SHOTS_MAX = 5000;
export const SHOT_NAME_MAX = 200;
export const SHOT_MOVE_MAX = 200;
export const SHOT_DESC_MAX = 10_000;
/** The write level of a project with at least one shot: older apps open it read-only (D-144). */
export const SHOTS_LEVEL = 8;
/** A size / angle key (also one a newer app may write): kept when well-formed. */
const SHOT_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;

/** A valid shot or null (also from collaborators). Idempotent. */
export function cleanShot(v: unknown): Shot | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  if (!id || id.length > 64 || !safeKey(id)) return null;
  const key = (x: unknown) => (typeof x === 'string' && SHOT_KEY_RE.test(x) ? x : '');
  const out: Shot = {
    id,
    sceneId: str(v.sceneId).slice(0, 64),
    name: cleanShortText(txt(v.name), SHOT_NAME_MAX),
    size: key(v.size),
    angle: key(v.angle),
    move: cleanShortText(txt(v.move), SHOT_MOVE_MAX),
    description: clipText(txt(v.description), SHOT_DESC_MAX),
  };
  if (isEmbeddedImage(v.image)) out.image = str(v.image);
  return out;
}

/** The shot list of a file: unknown (undefined) when the file has none – never „empty“ (D-144). */
export function cleanShots(raw: unknown): Shot[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: Shot[] = [];
  for (const x of raw) {
    const s = cleanShot(x);
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id);
    out.push(s);
    if (out.length >= SHOTS_MAX) break;
  }
  return out;
}

export function cleanShotOpts(raw: unknown): ShotOpts | undefined {
  return isObj(raw) && raw.orphans === 'delete' ? { orphans: 'delete' } : undefined;
}

/**
 * Projects whose shot list was unknown (an older app's file) and got its first shot before the shared
 * document's list was applied (D-144, as D-060 for the canvas): their pushes write, never delete, shots.
 * Cleared once the shared list is applied (main.ts applyRemoteProject).
 */
export const shotsPartial = new WeakSet<object>();

/** Whether a project has a shot or a shot option (then its write level is SHOTS_LEVEL, D-144). */
export const hasShots = (p: Partial<Pick<Project, 'shots' | 'shotOpts'>>): boolean => !!p.shots?.length || !!p.shotOpts;

// ------------------------------------------------------------------ colours of the script (#278, D-147; see scriptcolors.ts)

/** The part of a scene heading a rule looks at: anywhere, INT/EXT, the place, the time of day. */
export type HeadingField = 'any' | 'prefix' | 'location' | 'time';
export const HEADING_FIELDS: readonly HeadingField[] = ['any', 'prefix', 'location', 'time'];

/** A rule colouring scene headings whose part contains `text` (case and diacritics ignored); the first match wins. */
export interface HeadingRule {
  id: string;
  /** A part a newer app adds is kept as it is (well-formed) and matches nothing here. */
  field: HeadingField | (string & {});
  text: string;
  color: string;
}

/**
 * Colours of the script (#278, D-147): rules for scene headings and the colours characters were given by
 * hand (by character key – `scriptcolors.ts` charKey; a character without one has an automatic colour).
 * Absent on a project = unknown (a file of an app before colours): its absence never deletes anything.
 * Synchronised as `hrule/<id>` (a rule, its place in `o`) and `ccol/<key>` (a character's colour).
 */
export interface ScriptColors {
  rules: HeadingRule[];
  chars: Record<string, string>;
}

/** At most this many rules / characters with a colour of their own; a rule's text at most this long. */
export const HEADING_RULES_MAX = 200;
export const CHAR_COLORS_MAX = 2000;
export const HEADING_RULE_TEXT_MAX = 200;
/** A character key (characterName of a cue) at most this long. */
export const CHAR_KEY_MAX = 200;
/** The level of the first app with the script's colours (D-147): `lv` only – older apps may still write the project. */
export const COLORS_LEVEL = 9;

const COLOR_RE = /^#[0-9a-f]{6}$/i;
/** A colour as stored (#rrggbb, lower case) or '' when it isn't one. */
export const cleanColor = (v: unknown): string => (typeof v === 'string' && COLOR_RE.test(v) ? v.toLowerCase() : '');

/** A valid heading rule or null (also from collaborators). Idempotent. */
export function cleanHeadingRule(v: unknown): HeadingRule | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const color = cleanColor(v.color);
  if (!id || id.length > 64 || !safeKey(id) || !color) return null;
  const field = typeof v.field === 'string' && /^[a-z][a-z0-9-]{0,23}$/.test(v.field) ? v.field : 'any';
  return { id, field, text: cleanShortText(txt(v.text), HEADING_RULE_TEXT_MAX), color };
}

export function cleanHeadingRules(raw: unknown): HeadingRule[] {
  const out: HeadingRule[] = [];
  const seen = new Set<string>();
  for (const x of Array.isArray(raw) ? raw : []) {
    const r = cleanHeadingRule(x);
    if (!r || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
    if (out.length >= HEADING_RULES_MAX) break;
  }
  return out;
}

/** A character key as stored (non-empty, at most CHAR_KEY_MAX, never an object's own name) or ''. */
export const cleanCharKey = (k: unknown): string => {
  const s = typeof k === 'string' ? k : '';
  // A lone surrogate (half of a character, pasted) would change on the way to collaborators: never a key.
  return s && s.length <= CHAR_KEY_MAX && safeKey(s) && s === s.trim() && s === s.normalize('NFC') && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s) ? s : '';
};

export function cleanCharColors(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(raw)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(raw)) {
    const key = cleanCharKey(k);
    const c = cleanColor(v);
    if (!key || !c) continue;
    out[key] = c;
    if (++n >= CHAR_COLORS_MAX) break;
  }
  return out;
}

/** The script's colours of a file: unknown (undefined) when the file has none – never „empty“ (D-147). */
export function cleanScriptColors(raw: unknown): ScriptColors | undefined {
  if (!isObj(raw)) return undefined;
  return { rules: cleanHeadingRules(raw.rules), chars: cleanCharColors(raw.chars) };
}

/**
 * Projects whose colours were unknown (an older app's file) and got their first colour before the shared
 * document's colours were applied (as shotsPartial): their pushes write, never delete, colours.
 */
export const colorsPartial = new WeakSet<object>();

// ------------------------------------------------------------------ research and citations (#284, D-149; see research.ts)

/** A link of a research note: a Bible entity, a scene (id of its heading) or another note. */
export interface ResearchLink {
  k: 'ent' | 'scene' | 'note';
  id: string;
}
/** A research note; with `ref` (+ `quote`, `page`) it is a quotation from a source. */
export interface ResearchNote {
  id: string;
  title: string;
  text: string;
  links: ResearchLink[];
  ref?: string;
  quote?: string;
  page?: string;
  /** Kind of the note (#352, D-176); absent = a research note. */
  kind?: NoteKind;
  /** A template of notes, kept in the project (D-176): listed only under the „Šablony“ filter. */
  tpl?: true;
  /** The project's README (D-176): shown to whoever opens the project when it is new or changed there. */
  readme?: true;
  /**
   * When the README mark was set or removed here (ISO): the newest one counts – in a shared project marking
   * another note never rewrites the previous one (D-176, its record would win over a colleague's edits).
   */
  readmeAt?: string;
  /** Former titles (newest first, at most 10): in a shared project `[[old name]]` keeps leading here (D-176). */
  aka?: string[];
  /**
   * Bold, italic and underline of the text (#352 part B, D-176): spans over `text` (textmarks.ts, D-175), kept
   * in the note's record. Headings, lists, checklists and pictures are lines of the text itself (notedoc.ts).
   */
  fm?: Span[];
  created: string;
  updated: string;
  /** Imported from Zotero (#285, D-193): the annotation or note it came from. */
  zotero?: ZoteroLink;
}
/**
 * Where a source or a quotation came from in Zotero (#285, D-193) – for „Aktualizovat ze Zotera“ only. Never
 * anything that identifies the account: `lib` is 'u' (the user's own library, whichever account or the local
 * program) or 'g<number>' (a group); `key` the item's key; `ver` its version when written; `sum` a hash of what
 * was written (an edit here = another hash: the user's edit wins over Zotero's, D-193); `coll` the collection
 * imported whole (its new items come with an update); `lv` the library's version when written (an item of that
 * collection newer than every `lv` / `ver` is new – one deleted here doesn't come back).
 */
export interface ZoteroLink {
  lib: string;
  key: string;
  ver: number;
  sum: string;
  coll?: string;
  lv?: number;
}
/** At most this many former titles of a note (D-176). */
export const RNOTE_AKA_MAX = 10;
/** Kinds of research notes (D-176); 'research' is never stored (absent = research). */
export type NoteKind = 'character' | 'location' | 'general';
export const NOTE_KINDS: readonly { id: NoteKind | 'research'; label: string; plural: string }[] = [
  { id: 'character', label: 'Postava', plural: 'Postavy' },
  { id: 'location', label: 'Místo', plural: 'Místa' },
  { id: 'research', label: 'Rešerše', plural: 'Rešerše' },
  { id: 'general', label: 'Obecná', plural: 'Obecné' },
];
export const isNoteKind = (v: unknown): v is NoteKind => v === 'character' || v === 'location' || v === 'general';
/** A person's name as CSL-JSON has it: family + given, or one literal name (an institution). */
export interface RefName {
  family?: string;
  given?: string;
  literal?: string;
}
/** A source (a subset of CSL-JSON). `type`: a key of REF_TYPES ('' never; a newer app's key is kept). */
export interface Reference {
  id: string;
  /** Citation key of the imported file (BibTeX), for finding duplicates. */
  key?: string;
  type: string;
  title: string;
  authors: RefName[];
  editors?: RefName[];
  year?: string;
  container?: string;
  publisher?: string;
  place?: string;
  edition?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  doi?: string;
  url?: string;
  isbn?: string;
  accessed?: string;
  lang?: string;
  /** Imported from Zotero (#285, D-193). */
  zotero?: ZoteroLink;
}
/**
 * A citation in the script: anchored like a ScriptNote (element id + offsets + the cited text, found again
 * by the text) – the script's text never changes (D-149).
 */
export interface Citation {
  id: string;
  blockId: string;
  start: number;
  end: number;
  /** The script's text at the anchor (kept exactly as the script has it). */
  quote: string;
  ref: string;
  /** Where in the source: „s. 12“, „kap. 3“. */
  locator?: string;
}
export type CiteStyle = 'iso690' | 'apa' | 'chicago' | 'mla';
export const CITE_STYLES: readonly { id: CiteStyle; label: string }[] = [
  { id: 'iso690', label: 'ČSN ISO 690' },
  { id: 'apa', label: 'APA 7' },
  { id: 'chicago', label: 'Chicago (autor–rok)' },
  { id: 'mla', label: 'MLA 9' },
];
export interface ProjectResearch {
  notes: ResearchNote[];
  refs: Reference[];
  cites: Citation[];
  /** The project's citation style (absent = ČSN ISO 690). */
  style?: CiteStyle;
}
export const REF_TYPES: readonly { id: string; label: string }[] = [
  { id: 'book', label: 'Kniha' },
  { id: 'chapter', label: 'Kapitola v knize' },
  { id: 'article-journal', label: 'Článek v časopise' },
  { id: 'article-newspaper', label: 'Článek v novinách' },
  { id: 'webpage', label: 'Webová stránka' },
  { id: 'thesis', label: 'Závěrečná práce' },
  { id: 'report', label: 'Zpráva' },
  { id: 'film', label: 'Film / video' },
  { id: 'interview', label: 'Rozhovor' },
  { id: 'other', label: 'Jiný' },
];
/** Limits (D-149): a longer list is cut when read; texts are cut to these lengths. */
export const RESEARCH_NOTES_MAX = 5000;
export const RESEARCH_REFS_MAX = 5000;
export const RESEARCH_CITES_MAX = 10_000;
export const RNOTE_TITLE_MAX = 200;
export const RNOTE_TEXT_MAX = 50_000;
export const RNOTE_QUOTE_MAX = 10_000;
export const RNOTE_LINKS_MAX = 200;
export const REF_FIELD_MAX = 500;
export const REF_TITLE_MAX = 1000;
export const REF_NAMES_MAX = 100;
export const LOCATOR_MAX = 40;
/** The write level of a project with research: older apps open it read-only (D-149, as D-144). */
export const RESEARCH_LEVEL = 11;

const RKEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
const okId = (v: unknown): string => {
  const id = str(v);
  return id && id.length <= 64 && safeKey(id) ? id : '';
};
const shortOpt = (v: unknown, max: number): string | undefined => {
  const t = cleanShortText(txt(v), max);
  return t ? t : undefined;
};

/** Zotero's keys of items and collections (8 characters), a library ('u' or 'g' + a group's number). */
export const ZOTERO_KEY_RE = /^[A-Z0-9]{8}$/;
export const ZOTERO_LIB_RE = /^(u|g[1-9][0-9]{0,11})$/;

/** A link to Zotero (D-193): an invalid one is dropped (the item stays, it only no longer updates). */
export function cleanZoteroLink(v: unknown): ZoteroLink | undefined {
  if (!isObj(v)) return undefined;
  const lib = str(v.lib);
  const key = str(v.key);
  const ver = v.ver;
  const sum = str(v.sum);
  if (!ZOTERO_LIB_RE.test(lib) || !ZOTERO_KEY_RE.test(key) || typeof ver !== 'number' || !Number.isSafeInteger(ver) || ver < 0 || !/^[0-9a-z]{1,16}$/.test(sum)) return undefined;
  const out: ZoteroLink = { lib, key, ver, sum };
  const coll = str(v.coll);
  if (ZOTERO_KEY_RE.test(coll)) out.coll = coll;
  if (typeof v.lv === 'number' && Number.isSafeInteger(v.lv) && v.lv > 0) out.lv = v.lv;
  return out;
}

function cleanName(v: unknown): RefName | null {
  if (!isObj(v)) return null;
  const out: RefName = {};
  const f = shortOpt(v.family, 200);
  const g = shortOpt(v.given, 200);
  const l = shortOpt(v.literal, 300);
  if (f) out.family = f;
  if (g) out.given = g;
  if (l) out.literal = l;
  return out.family || out.literal || out.given ? out : null;
}
const cleanNames = (v: unknown): RefName[] => (Array.isArray(v) ? v.map(cleanName).filter((x): x is RefName => !!x).slice(0, REF_NAMES_MAX) : []);

export function cleanResearchNote(v: unknown): ResearchNote | null {
  if (!isObj(v)) return null;
  const id = okId(v.id);
  if (!id) return null;
  const links: ResearchLink[] = [];
  const seen = new Set<string>();
  if (Array.isArray(v.links)) {
    for (const l of v.links) {
      if (!isObj(l) || (l.k !== 'ent' && l.k !== 'scene' && l.k !== 'note')) continue;
      const lid = str(l.id);
      if (!lid || lid.length > 64 || seen.has(`${l.k}:${lid}`)) continue;
      seen.add(`${l.k}:${lid}`);
      links.push({ k: l.k, id: lid });
      if (links.length >= RNOTE_LINKS_MAX) break;
    }
  }
  const out: ResearchNote = {
    id,
    title: cleanShortText(txt(v.title), RNOTE_TITLE_MAX),
    text: clipText(txt(v.text), RNOTE_TEXT_MAX),
    links,
    created: str(v.created).slice(0, 40),
    updated: str(v.updated).slice(0, 40),
  };
  const ref = okId(v.ref);
  if (ref) out.ref = ref;
  const quote = clipText(txt(v.quote), RNOTE_QUOTE_MAX);
  if (quote) out.quote = quote;
  const page = shortOpt(v.page, LOCATOR_MAX);
  if (page) out.page = page;
  if (isNoteKind(v.kind)) out.kind = v.kind;
  if (v.tpl === true) out.tpl = true;
  else {
    if (v.readme === true) out.readme = true;
    const at = str(v.readmeAt).slice(0, 40);
    if (at) out.readmeAt = at;
  }
  if (Array.isArray(v.aka)) {
    const seen = new Set<string>();
    const aka = v.aka.map((x) => cleanShortText(txt(x), RNOTE_TITLE_MAX)).filter((x) => x && !seen.has(x.toLocaleLowerCase('cs')) && !!seen.add(x.toLocaleLowerCase('cs'))).slice(0, RNOTE_AKA_MAX);
    if (aka.length) out.aka = aka;
  }
  // Only the kinds a note has (a highlight or footnote from elsewhere is dropped – D-176).
  const fm = cleanSpans(v.fm, out.text.length).filter((m) => m.k === 'bold' || m.k === 'italic' || m.k === 'underline');
  if (fm.length) out.fm = fm;
  const z = cleanZoteroLink(v.zotero);
  if (z) out.zotero = z;
  return out;
}

const REF_SHORT_FIELDS = ['year', 'container', 'publisher', 'place', 'edition', 'volume', 'issue', 'pages', 'doi', 'url', 'isbn', 'accessed', 'lang'] as const;

export function cleanReference(v: unknown): Reference | null {
  if (!isObj(v)) return null;
  const id = okId(v.id);
  if (!id) return null;
  const type = typeof v.type === 'string' && RKEY_RE.test(v.type) ? v.type : 'other';
  const out: Reference = { id, type, title: cleanShortText(txt(v.title), REF_TITLE_MAX), authors: cleanNames(v.authors) };
  const key = shortOpt(v.key, 200);
  if (key) out.key = key;
  const eds = cleanNames(v.editors);
  if (eds.length) out.editors = eds;
  for (const f of REF_SHORT_FIELDS) {
    const t = shortOpt(v[f], f === 'container' ? REF_TITLE_MAX : REF_FIELD_MAX);
    if (t) out[f] = t;
  }
  const z = cleanZoteroLink(v.zotero);
  if (z) out.zotero = z;
  return out;
}

export function cleanCitation(v: unknown): Citation | null {
  if (!isObj(v)) return null;
  const id = okId(v.id);
  const ref = okId(v.ref);
  const blockId = str(v.blockId);
  if (!id || !ref || !blockId || blockId.length > 64) return null;
  const start = Math.max(0, Math.floor(num(v.start, 0)));
  const end = Math.max(start, Math.floor(num(v.end, start)));
  const out: Citation = { id, blockId, start, end, quote: clipText(str(v.quote), RNOTE_QUOTE_MAX), ref };
  const loc = shortOpt(v.locator, LOCATOR_MAX);
  if (loc) out.locator = loc;
  return out;
}

function cleanList<T extends { id: string }>(raw: unknown, clean: (v: unknown) => T | null, max: number): T[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const x of raw) {
    const c = clean(x);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
    if (out.length >= max) break;
  }
  return out;
}

export const isCiteStyle = (v: unknown): v is CiteStyle => CITE_STYLES.some((s) => s.id === v);

/** The research of a file: unknown (undefined) when the file has none – never „empty“ (D-149). Idempotent. */
export function cleanResearch(raw: unknown): ProjectResearch | undefined {
  if (!isObj(raw)) return undefined;
  const out: ProjectResearch = {
    notes: cleanList(raw.notes, cleanResearchNote, RESEARCH_NOTES_MAX),
    refs: cleanList(raw.refs, cleanReference, RESEARCH_REFS_MAX),
    cites: cleanList(raw.cites, cleanCitation, RESEARCH_CITES_MAX),
  };
  if (isCiteStyle(raw.style) && raw.style !== 'iso690') out.style = raw.style;
  return out;
}

/**
 * Projects whose research was unknown (an older app's file) and got its first item before the shared
 * document's research was applied (as shotsPartial): their pushes write, never delete, research.
 */
export const researchPartial = new WeakSet<object>();

/**
 * Whether a project has research (then its write level is RESEARCH_LEVEL, D-149). The citation style alone
 * does not count: it is a setting (an older version drops it, nothing else) and must not lock the project.
 */
export const hasResearch = (p: Partial<Pick<Project, 'research'>>): boolean => {
  const r = p.research;
  return !!r && (r.notes.length > 0 || r.refs.length > 0 || r.cites.length > 0);
};

// ------------------------------------------------------------------ paragraph alternates (#346, D-172; see alts.ts)

/**
 * Where an alternate came from (#346): `merge` = a conflict of a merge kept as an alternate (branches, feature 9),
 * `l` = what was merged (a branch's or a version's name). Unknown kinds of newer versions are kept.
 */
export interface AltSource {
  k: string;
  l?: string;
}
/**
 * An alternate version of a script paragraph (#346, D-172): its own type and text, anchored to the paragraph's
 * id (`b`) – the script's text is always the active version. `o` orders the alternates of one paragraph.
 */
export interface Alt {
  id: string;
  b: string;
  type: ElementType;
  text: string;
  /** Created / last taken out of the script (Unix ms). */
  at: number;
  o: number;
  src?: AltSource;
  /** Its formatting and footnotes (#353, #359): spans over its text. */
  fm?: Span[];
}
/** A paragraph with its formatting and footnotes (#353, #359) while it moves to an alternate or the stash and back. */
export type MarkedBlock = Block & { fm?: Span[] };

/** Limits (D-172): a longer list is cut when read, texts are cut; a paragraph gets no new alternate past ALTS_PER_BLOCK. */
export const ALTS_MAX = 10_000;
export const ALTS_PER_BLOCK = 50;
export const ALT_TEXT_MAX = 50_000;
/** All alternates' text together: no new alternate past it (a project must always stay small enough to save). */
export const ALTS_TEXT_TOTAL = 5_000_000;
/** Reading cuts only past this (an undo or a merge may go a little past ALTS_MAX – never dropped then). */
const ALTS_READ_MAX = 2 * ALTS_MAX;

export function cleanAlt(v: unknown): Alt | null {
  if (!isObj(v)) return null;
  const id = okId(v.id);
  const b = str(v.b);
  if (!id || !b || b.length > 64 || typeof v.text !== 'string') return null;
  const out: Alt = {
    id,
    b,
    type: ELEMENT_ORDER.includes(v.type as ElementType) ? (v.type as ElementType) : 'action',
    text: clipText(v.text, ALT_TEXT_MAX),
    at: Math.max(0, num(v.at, 0)),
    o: num(v.o, 0),
  };
  if (isObj(v.src) && typeof v.src.k === 'string' && v.src.k && v.src.k.length <= 20) {
    out.src = { k: v.src.k };
    const l = shortOpt(v.src.l, 200);
    if (l) out.src.l = l;
  }
  const fm = cleanSpans(v.fm, out.text.length);
  if (fm.length) out.fm = fm;
  return out;
}

/** The alternates of a file: unknown (undefined) when the file has none – never „empty“ (as research). Idempotent. */
export function cleanAlts(raw: unknown): Alt[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  // ALTS_PER_BLOCK limits only new alternates (alts.ts): reading never drops one a merge or an undo kept.
  return cleanList(raw, cleanAlt, ALTS_READ_MAX);
}

/**
 * Projects whose alternates were unknown (an older file) and got their first one before the shared document's
 * were applied (as researchPartial): their pushes write, never delete, alternates.
 */
export const altsPartial = new WeakSet<object>();

// ------------------------------------------------------------------ translations (#360, D-181; see translation.ts)

/**
 * The translation of one script paragraph (`b` = its id) into one language (`l`, a BCP 47 tag). The id is always
 * `<l>:<b>` – the same paragraph translated on two devices is one record (merged, never doubled). `h` = the
 * fingerprint of the original's text the translation was made from (a changed original is shown as such).
 */
export interface Translation {
  id: string;
  b: string;
  l: string;
  text: string;
  h?: string;
}
/**
 * Limits (D-181): a translation's text is cut; no new translation past TRANSLATIONS_MAX records or past
 * TRANSLATIONS_TEXT_TOTAL characters of all of them (a project must always stay small enough to save); reading
 * cuts only past twice the records (an undo or a merge may go a little past – never dropped then).
 */
export const TRANSLATION_TEXT_MAX = 50_000;
export const TRANSLATIONS_MAX = 100_000;
export const TRANSLATIONS_TEXT_TOTAL = 10_000_000;
const TRANSLATIONS_READ_MAX = 2 * TRANSLATIONS_MAX;
/** A language tag of a translation: „cs“, „en“, „en-GB“, „pt-BR“ … (a newer app's language is kept). */
export const isLangTag = (v: unknown): v is string => typeof v === 'string' && /^[a-z]{2,3}(-[A-Z][A-Za-z]{1,3})?$/.test(v);
/** The record id of a paragraph's translation into a language. */
export const trId = (l: string, b: string): string => `${l}:${b}`;

export function cleanTranslation(v: unknown): Translation | null {
  if (!isObj(v)) return null;
  const b = okId(v.b);
  const l = v.l;
  if (!b || !isLangTag(l) || typeof v.text !== 'string') return null;
  const out: Translation = { id: trId(l, b), b, l, text: clipText(stripInvisible(v.text), TRANSLATION_TEXT_MAX) };
  if (typeof v.h === 'string' && /^[0-9a-z]{1,16}$/.test(v.h)) out.h = v.h;
  return out;
}

/** The translations of a file: unknown (undefined) when the file has none – never „empty“ (as alternates). Idempotent. */
export function cleanTranslations(raw: unknown): Translation[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return cleanList(raw, cleanTranslation, TRANSLATIONS_READ_MAX);
}

/**
 * Projects whose translations were unknown (an older file) and got their first one before the shared document's
 * were applied (as altsPartial): their pushes write, never delete, translations.
 */
export const translationsPartial = new WeakSet<object>();

// ------------------------------------------------------------------ stash and omitted scenes (#355, D-173; see stash.ts)

/**
 * An item of the stash (#355, D-173): discarded material with an optional title, its paragraphs apart
 * (`StashPara.s`). `omit` = the id of the heading of an omitted scene (it stays in the script as OMITTED –
 * its number and every link to it stay), `heading` = that heading's text before it was omitted.
 */
export interface StashItem {
  id: string;
  title: string;
  /** Created (Unix ms). */
  at: number;
  /** Place among the items. */
  o: number;
  omit?: string;
  heading?: string;
  /** The omitted heading's formatting and footnotes (#359): spans over `heading`. */
  hfm?: Span[];
}
/** A paragraph of a stash item: as a script paragraph (its id kept from the script), `s` = its item, `o` = its place. */
export interface StashPara {
  id: string;
  s: string;
  type: ElementType;
  text: string;
  o: number;
  synopsis?: string;
  color?: string;
  dual?: 1;
  /** An image paragraph's picture (#359, D-177): kept while the paragraph is in the stash. */
  img?: BlockImage;
  /** Its formatting and footnotes (#353, #359): spans over its text. */
  fm?: Span[];
}
export interface ProjectStash {
  items: StashItem[];
  paras: StashPara[];
}
/** Limits (D-173): no new item / paragraph past them (refused, said – never cut); reading cuts only past twice as many. */
export const STASH_ITEMS_MAX = 2_000;
export const STASH_PARAS_MAX = 50_000;
export const STASH_TITLE_MAX = 200;

export function cleanStashItem(v: unknown): StashItem | null {
  if (!isObj(v)) return null;
  const id = okId(v.id);
  if (!id) return null;
  const out: StashItem = { id, title: shortOpt(v.title, STASH_TITLE_MAX) ?? '', at: Math.max(0, num(v.at, 0)), o: num(v.o, 0) };
  const omit = okId(v.omit);
  if (omit) {
    out.omit = omit;
    out.heading = str(v.heading);
    const hfm = cleanSpans(v.hfm, out.heading.length);
    if (hfm.length) out.hfm = hfm;
  }
  return out;
}

export function cleanStashPara(v: unknown): StashPara | null {
  if (!isObj(v)) return null;
  const id = okId(v.id);
  const s = okId(v.s);
  if (!id || !s || typeof v.text !== 'string') return null;
  const out: StashPara = { id, s, type: ELEMENT_TYPES.includes(v.type as ElementType) ? (v.type as ElementType) : 'action', text: v.text, o: num(v.o, 0) };
  if (str(v.synopsis)) out.synopsis = str(v.synopsis);
  if (str(v.color)) out.color = str(v.color);
  if (v.dual === 1 && out.type === 'character') out.dual = 1;
  const img = out.type === 'image' ? cleanBlockImage(v.img) : undefined;
  if (img) out.img = img;
  const fm = cleanSpans(v.fm, out.text.length);
  if (fm.length) out.fm = fm;
  return out;
}

/** The stash of a file: unknown (undefined) when the file has none – never „empty“ (as research). Idempotent. */
export function cleanStash(raw: unknown): ProjectStash | undefined {
  if (!isObj(raw)) return undefined;
  const items = cleanList(raw.items, cleanStashItem, 2 * STASH_ITEMS_MAX);
  const paras = cleanList(raw.paras, cleanStashPara, 2 * STASH_PARAS_MAX);
  // Paragraphs whose item is gone (deleted on one device, edited on another – the edit wins): their item again,
  // untitled, at the top – never text nobody can see.
  const have = new Set(items.map((x) => x.id));
  const top = items.reduce((m, x) => Math.min(m, x.o), 0);
  for (const x of paras) {
    if (have.has(x.s)) continue;
    have.add(x.s);
    items.push({ id: x.s, title: '', at: 0, o: top - 1 });
  }
  return { items, paras };
}

/**
 * Projects whose stash was unknown (an older file) and got its first item before the shared document's stash
 * was applied (as researchPartial): their pushes write, never delete, the stash.
 */
export const stashPartial = new WeakSet<object>();

// ------------------------------------------------------------------ branches (#358, D-179; see branches.ts)

/**
 * The link of a branch to its main version (#358, D-179): the branch's id (its record in the main version), the
 * main version's name when the branch was made, when, and `base` = the main version's project JSON then, images
 * replaced by references (versions.ts `prepare`) – the base of a three-way merge back ('' = unknown).
 */
export interface BranchLink {
  id: string;
  name: string;
  of: string;
  at: number;
  base: string;
  /**
   * The last merge into the main version (#358): `base` is then the branch as it was merged (the main version's
   * record has the same `m` while that merge stands); `ob` = the base the branch was made with – used whenever
   * that merge is not in the main version (undone there, an older version restored, another project).
   */
  mt?: number;
  ob?: string;
}
/** active → merged (merged into the main version and archived) / archived; back to active by hand. */
export const BRANCH_STATES = ['active', 'merged', 'archived'] as const;
export type BranchState = (typeof BRANCH_STATES)[number];
/** A branch as the main version knows it (#358, D-179): `st` = when its state changed, `m` = its last merge. */
export interface BranchRecord {
  id: string;
  name: string;
  at: number;
  state: BranchState;
  st: number;
  m?: number;
}
export const BRANCH_NAME_MAX = 80;
export const BRANCHES_MAX = 500;
/** The base of a branch (characters): as a version's content (MAX_VERSION_BYTES). */
export const BRANCH_BASE_MAX = 64 * 1024 * 1024;

export function cleanBranchLink(v: unknown): BranchLink | undefined {
  if (!isObj(v)) return undefined;
  const id = okId(v.id);
  if (!id) return undefined;
  const base = typeof v.base === 'string' && v.base.length <= BRANCH_BASE_MAX ? v.base : '';
  const out: BranchLink = { id, name: shortOpt(v.name, BRANCH_NAME_MAX) ?? '', of: shortOpt(v.of, 200) ?? '', at: Math.max(0, num(v.at, 0)), base };
  if (typeof v.mt === 'number' && Number.isFinite(v.mt) && v.mt > 0) {
    out.mt = v.mt;
    if (typeof v.ob === 'string' && v.ob.length <= BRANCH_BASE_MAX) out.ob = v.ob;
  }
  return out;
}

export function cleanBranchRecord(v: unknown): BranchRecord | null {
  if (!isObj(v)) return null;
  const id = okId(v.id);
  if (!id) return null;
  const out: BranchRecord = {
    id,
    name: shortOpt(v.name, BRANCH_NAME_MAX) ?? '',
    at: Math.max(0, num(v.at, 0)),
    state: BRANCH_STATES.includes(v.state as BranchState) ? (v.state as BranchState) : 'active',
    st: Math.max(0, num(v.st, 0)),
  };
  const m = num(v.m, 0);
  if (m > 0) out.m = m;
  return out;
}

/** The branches of a file: unknown (undefined) when the file has none – never „empty“ (as alternates). Idempotent. */
export function cleanBranches(raw: unknown): BranchRecord[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return cleanList(raw, cleanBranchRecord, BRANCHES_MAX);
}

/** Projects whose branches were unknown (an older file) and got their first one before the shared document's: write, never delete. */
export const branchesPartial = new WeakSet<object>();

// ------------------------------------------------------------------ TV season (#361, D-180; see season.ts)

/**
 * A season card's link (D-180): `e` = its episode (the act / column it was taken to the episode from), `t` / `x` =
 * its title / text as both files last agreed (the base of the next exchange); missing = not exchanged yet;
 * `ot` / `ox` = the other file's version already kept as a conflict (not reported again).
 */
export interface SeasonCard {
  e: string;
  t?: string;
  x?: string;
  ot?: string;
  ox?: string;
}
/** A season file (D-180): its id, the episodes (act ids) whose script was made and when, the cards taken to them. */
export interface SeasonData {
  id: string;
  eps: Record<string, number>;
  cards: Record<string, SeasonCard>;
}
/** An episode's card taken from the season (D-180): `s` = the season card, `t` / `x` / `ot` / `ox` as SeasonCard's. */
export interface EpisodeCard {
  s: string;
  t?: string;
  x?: string;
  ot?: string;
  ox?: string;
}
/** An episode's link to its season (D-180): the season's id, its column (act id), the season's name when last seen. */
export interface EpisodeLink {
  sid: string;
  eid: string;
  name: string;
  cards: Record<string, EpisodeCard>;
}
export const SEASON_NAME_MAX = 200;
/** A card's title / text kept as a base: as a beat's (the Beat Board keeps no longer ones). */
export const SEASON_BASE_MAX = 100_000;
export const SEASON_CARDS_MAX = 20_000;

const baseText = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= SEASON_BASE_MAX ? v : undefined);

/** A card link's base fields (both kinds): only well-formed texts. */
function cardBase<T extends { t?: string; x?: string; ot?: string; ox?: string }>(out: T, v: Record<string, unknown>): T {
  for (const k of ['t', 'x', 'ot', 'ox'] as const) {
    const t = baseText(v[k]);
    if (t !== undefined) out[k] = t;
  }
  return out;
}

/** A record of cards keyed by card id: well-formed ones only, at most SEASON_CARDS_MAX. */
function cleanCards<T>(v: unknown, one: (x: Record<string, unknown>) => T | null): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isObj(v)) return out;
  let n = 0;
  for (const [k, x] of Object.entries(v)) {
    if (n >= SEASON_CARDS_MAX) break;
    if (!okId(k) || !isObj(x)) continue;
    const c = one(x);
    if (c) {
      out[k] = c;
      n++;
    }
  }
  return out;
}

export function cleanSeason(v: unknown): SeasonData | undefined {
  if (!isObj(v)) return undefined;
  const id = okId(v.id);
  if (!id) return undefined;
  const eps: Record<string, number> = {};
  if (isObj(v.eps)) for (const [k, at] of Object.entries(v.eps)) if (okId(k) && typeof at === 'number' && Number.isFinite(at) && at >= 0) eps[k] = at;
  const cards = cleanCards<SeasonCard>(v.cards, (x) => (okId(x.e) ? cardBase<SeasonCard>({ e: okId(x.e) }, x) : null));
  return { id, eps, cards };
}

export function cleanEpisode(v: unknown): EpisodeLink | undefined {
  if (!isObj(v)) return undefined;
  const sid = okId(v.sid);
  const eid = okId(v.eid);
  if (!sid || !eid) return undefined;
  const cards = cleanCards<EpisodeCard>(v.cards, (x) => (okId(x.s) ? cardBase<EpisodeCard>({ s: okId(x.s) }, x) : null));
  return { sid, eid, name: shortOpt(v.name, SEASON_NAME_MAX) ?? '', cards };
}

/** State of a merge conflict – only ever moves forward (open → resolved → gone). */
export const CONFLICT_STATES = ['open', 'resolved', 'gone'] as const;
export type ConflictState = (typeof CONFLICT_STATES)[number];
/**
 * 'text' (marked in a longer text) | 'value' (short name / non-text value) | 'image' | 'copy' (a conflict copy of the
 * project) | 'deleted' (an edit of an item a collaborator deleted, #571: `kept` = the item in words, `other` = the
 * edited text); unknown kinds of newer versions are kept.
 */
export type ConflictKind = 'text' | 'value' | 'image' | 'copy' | 'deleted' | (string & {});
/** Where in the project: collection, item id, field (e.g. blocks / <id> / text, bible / <id> / name, f / meta / title). */
export interface ConflictPlace {
  col: string;
  item: string;
  field: string;
}
/** A place where a merge kept both versions (see D-037). Content is shared; `gone` keeps only id + state. */
export interface MergeConflict {
  /** From the content, never a time ('mc' + hash): the same conflict found on two devices is one record. */
  id: string;
  state: ConflictState;
  kind?: ConflictKind;
  place?: ConflictPlace;
  /** The version kept in the project (a text: the sentence; a value: its JSON). */
  kept?: string;
  /** The other version. */
  other?: string;
  /** The other version did not fit the limit – it can't be applied from the list. */
  cut?: true;
  /** The other version is only on the device that found the conflict (image over the limit). */
  onDevice?: true;
  /** Kind 'copy': the name of the conflict copy and where it was made ('file': a local file's copy, on the device that made it). */
  copy?: { file: string; src: 'drive' | 'shared' | 'file' };
  /** When / who found it (ISO time, author name) – not part of the id. */
  at?: string;
  by?: string;
  /** State 'resolved': how, when, by whom; `chosen` = hash of the value chosen (a conflict found again with another value is new). */
  res?: { at?: string; by?: string; how?: 'kept' | 'other' | 'edited'; chosen?: string };
}

let seq = 0;
export function uid(): string {
  seq = (seq + 1) % 1_000_000;
  return Date.now().toString(36) + seq.toString(36) + Math.random().toString(36).slice(2, 6);
}

export const DEFAULT_PLOTLINES: PlotLine[] = [
  { id: 'a', name: 'A-linka', color: '#e5484d' },
  { id: 'b', name: 'B-linka', color: '#3e63dd' },
  { id: 'c', name: 'C-linka', color: '#30a46c' },
  { id: 'd', name: 'D-linka', color: '#f5a524' },
  { id: 'e', name: 'Motiv', color: '#8e4ec6' },
  { id: 'f', name: 'Flashback', color: '#12a594' },
];

/**
 * The project's own id (#336, D-163): `meta.pid`, a text field of the metadata – validation keeps unknown
 * text fields of `meta` (normalizeMeta) and it travels with `f/meta` when shared. It
 * keys what this device keeps for the project (the voices of the table read). Made only when first
 * needed; a copy of the project (Uložit jako, a copied file, a restored version) keeps it, a new project,
 * an import and a template never get one from elsewhere (they start from emptyMeta). Not unique by
 * design: two copies sharing it share only device preferences.
 */
export function projectPid(p: Pick<Project, 'meta'>): string | null {
  const v = (p.meta as unknown as Record<string, unknown>).pid;
  // Never a name objects inherit (`__proto__`, `constructor`, `toString` …): it keys plain objects.
  return typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v) && !(v in Object.prototype) ? v : null;
}

/** A new project id (random, as `uid` but longer). */
export function newPid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `${uid()}${uid()}${uid()}`;
}

/** The metadata with the project's id (a copy; the id kept when there is one). */
export function metaWithPid(meta: TitleMeta, pid: string): TitleMeta {
  return { ...meta, pid } as TitleMeta;
}

export function emptyMeta(): TitleMeta {
  return { title: '', credit: 'Scénář', author: '', source: '', draftDate: '', contact: '' };
}

export function newProject(blocks?: Block[]): Project {
  // One list of lines from the start (D-132): the same join as an older project gets.
  const beatBoard = emptyBoard();
  beatBoard.lanes = unifyLines(DEFAULT_PLOTLINES, beatBoard.lanes, [], false);
  return {
    format: 'aidraft',
    version: 1,
    meta: emptyMeta(),
    plotLines: plotMirror(beatBoard.lanes),
    pageSize: 'a4',
    blocks: blocks && blocks.length ? blocks : [{ id: uid(), type: 'scene', text: '' }],
    beatBoard,
    noteTags: DEFAULT_NOTE_TAGS.map((t) => ({ ...t })),
    notes: [],
    revisions: emptyRevisions(),
    sceneLock: { locked: false, numbers: {} },
    bible: emptyBible(),
    schedule: emptySchedule(),
    budget: emptyBudget(),
    shots: [],
    scriptColors: { rules: [], chars: {} },
    research: { notes: [], refs: [], cites: [] },
    work: { statuses: [], marks: {}, tasks: [] },
  };
}

function normalizeBudget(raw: unknown): ProjectBudget {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProjectBudget>;
  const cats = BUDGET_CATEGORIES.map((c) => c.id);
  const items: BudgetItem[] = Array.isArray(b.items)
    ? (b.items as Partial<BudgetItem>[])
        .filter((x) => x && typeof x === 'object')
        .map((x, i) => {
          const it: BudgetItem = {
            id: str(x.id) || autoId('budget', i),
            category: cats.includes(x.category as BudgetCategoryId) ? (x.category as BudgetCategoryId) : 'atl',
            description: txt(x.description),
            unit: (x.unit as BudgetUnit) in BUDGET_UNITS ? (x.unit as BudgetUnit) : 'flat',
            quantity: Math.max(0, num(x.quantity, 1)),
            rate: Math.max(0, num(x.rate, 0)),
            note: txt(x.note),
          };
          if (x.perShootDay) it.perShootDay = true;
          return it;
        })
    : [];
  return { currency: CURRENCIES.includes(b.currency as Currency) ? (b.currency as Currency) : 'CZK', items };
}

function normalizeSchedule(raw: unknown): ShootingSchedule {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<ShootingSchedule>;
  const seen = new Set<string>();
  const days: ShootingDay[] = Array.isArray(s.days)
    ? (s.days as Partial<ShootingDay>[])
        .filter((d) => d && typeof d === 'object')
        .map((d, di) => ({
          id: str(d.id) || autoId('day', di),
          date: /^\d{4}-\d{2}-\d{2}$/.test(str(d.date)) ? str(d.date) : '',
          title: txt(d.title),
          callTime: /^\d{1,2}:\d{2}$/.test(str(d.callTime)) ? str(d.callTime) : '',
          notes: txt(d.notes),
          items: (Array.isArray(d.items) ? (d.items as Partial<StripItem>[]) : [])
            .filter((it) => it && typeof it === 'object' && (it.isBanner ? true : !!it.sceneId))
            .map((it, si): StripItem => {
              const item: StripItem = { id: str(it.id) || autoId(`strip-${di}`, si) };
              if (it.isBanner) {
                item.isBanner = true;
                item.bannerKind = BANNER_KINDS.includes(it.bannerKind as BannerKind) ? (it.bannerKind as BannerKind) : 'note';
                item.label = txt(it.label);
              } else item.sceneId = str(it.sceneId);
              const e = num(it.pageCountEighths, NaN);
              if (e > 0) item.pageCountEighths = Math.round(e);
              const r = num(it.rank, NaN);
              if (Number.isFinite(r)) item.rank = r;
              return item;
            })
            // a scene is scheduled only once
            .filter((it) => {
              if (!it.sceneId) return true;
              if (seen.has(it.sceneId)) return false;
              seen.add(it.sceneId);
              return true;
            }),
        }))
    : [];
  return { days };
}

function normalizeBible(raw: unknown): ProjectBible {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProjectBible>;
  const entities: BibleEntity[] = Array.isArray(b.entities)
    ? (b.entities as Partial<BibleEntity>[])
        .filter((e) => e && BIBLE_KINDS.includes(e.kind as BibleKind))
        .map((e, i) => ({
          id: str(e.id) || autoId('entity', i),
          kind: e.kind as BibleKind,
          name: txt(e.name),
          description: txt(e.description),
          category: txt(e.category),
          aliases: Array.isArray(e.aliases) ? e.aliases.map((a) => txt(a)).filter(Boolean) : [],
          images: Array.isArray(e.images) ? e.images.map((i) => str(i)).filter((i) => i.startsWith('data:image/')) : [],
          ...(num(e.dayRate, 0) > 0 ? { dayRate: num(e.dayRate, 0) } : {}),
          ...(okId(e.bd) ? { bd: okId(e.bd) } : {}),
          ...(okId(e.src) ? { src: okId(e.src) } : {}),
          updatedAt: num(e.updatedAt, 0),
        }))
    : [];
  const ids = new Set(entities.map((e) => e.id));
  const links: SceneEntityLink[] = Array.isArray(b.links)
    ? (b.links as Partial<SceneEntityLink>[])
        .filter((l) => l && ids.has(str(l.entityId)) && l.sceneId)
        .map((l, i) => ({ id: str(l.id) || autoId('link', i), sceneId: str(l.sceneId), entityId: str(l.entityId), note: txt(l.note) }))
    : [];
  // Scene breakdown (D-171): marks of entities that exist, own categories; empty lists are not kept.
  // Marks of missing items dropped before the cap, the caps of reading above those of adding (two devices merged).
  const marks = cleanList(Array.isArray(b.marks) ? b.marks.filter((m) => isObj(m) && ids.has(str(m.entityId))) : [], cleanBreakdownMark, BD_MARKS_READ_MAX);
  const cats = cleanList(b.cats, cleanBreakdownCat, BD_CATS_READ_MAX);
  return { entities, links, ...(marks.length ? { marks } : {}), ...(cats.length ? { cats } : {}) };
}

export function cleanBreakdownMark(v: unknown): BreakdownMark | null {
  if (!isObj(v)) return null;
  const id = okId(v.id);
  const entityId = str(v.entityId);
  const blockId = str(v.blockId);
  if (!id || !entityId || !blockId || blockId.length > 64) return null;
  const start = Math.max(0, Math.floor(num(v.start, 0)));
  const end = Math.floor(num(v.end, start));
  const quote = clipText(str(v.quote), RNOTE_QUOTE_MAX);
  return end > start && quote ? { id, blockId, start, end, quote, entityId } : null; // an empty mark marks nothing
}

export function cleanBreakdownCat(v: unknown): BreakdownCat | null {
  if (!isObj(v)) return null;
  const id = okId(v.id);
  const name = cleanShortText(txt(v.name), BD_CAT_NAME_MAX);
  return id && name ? { id, name } : null;
}

/** The revision marks of what is in the stash are kept under ids beginning so (#835, `stashRevKey`). */
export const STASH_REV = 'stash:';

function normalizeRevisions(raw: unknown): RevisionState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<RevisionState>;
  const list: Revision[] = Array.isArray(r.list)
    ? (r.list as Partial<Revision>[])
        .filter((x) => x && x.id)
        .map((x) => ({
          id: str(x.id),
          colorIndex: Math.max(0, Math.floor(num(x.colorIndex, 0))),
          name: txt(x.name),
          date: str(x.date),
          locked: !!x.locked,
          ...((c) => (c ? { color: c } : {}))(cleanRevColor(x.color)),
        }))
    : [];
  const ids = new Set(list.map((x) => x.id));
  const marks: Record<string, BlockRevision> = {};
  if (r.marks && typeof r.marks === 'object') {
    for (const [blockId, v] of Object.entries(r.marks as Record<string, Partial<BlockRevision>>)) {
      const m = Array.isArray(v?.m)
        ? v.m.filter((t) => Array.isArray(t) && ids.has(str(t[2])) && num(t[1], 0) > num(t[0], 0)).map((t) => [num(t[0], 0), num(t[1], 0), str(t[2])] as [number, number, string])
        : [];
      const l = v?.l && ids.has(str(v.l)) ? str(v.l) : undefined;
      // (Of a paragraph in the stash also that it has none: the marks under its own id are another one's, #835.)
      if (m.length || l || (blockId.startsWith(STASH_REV) && Array.isArray(v?.m))) marks[blockId] = l ? { m, l } : { m };
    }
  }
  const current = r.current && ids.has(str(r.current)) ? str(r.current) : null;
  const palette = cleanRevPalette(r.palette);
  return { active: !!r.active && !!current, current, list, marks, ...(palette ? { palette } : {}) };
}

function normalizeLock(raw: unknown): SceneLock {
  const l = (raw && typeof raw === 'object' ? raw : {}) as Partial<SceneLock>;
  const numbers: Record<string, string> = {};
  if (l.numbers && typeof l.numbers === 'object') for (const [k, v] of Object.entries(l.numbers)) numbers[k] = txt(v);
  return { locked: !!l.locked, numbers };
}

/** Text value: strings as they are, numbers / booleans as text, anything else (objects, arrays …) -> `d`. */
const str = (v: unknown, d = ''): string =>
  typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : d;
/**
 * Text the user wrote that is shown outside the script (names, descriptions, notes, comments): as str,
 * without invisible characters (D-120 – bidi controls, zero-width characters). Never for ids, keys,
 * colours or the script's own text (blocks, a note's quote).
 */
const txt = (v: unknown, d = ''): string => stripInvisible(str(v, d));
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Replacement id for an item that came without one. Deterministic (the same data gives the same
 * id on every device and every load, so collaborators never diverge); "~" never appears in ids the
 * app creates itself (uid() is base36), so it cannot collide with an existing id.
 */
function autoId(kind: string, index: number): string {
  return `${kind}~${index}`;
}

function normalizeComments(raw: unknown, parent: string): Comment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isObj)
    .map((c, i) => ({ id: str(c.id) || autoId(`${parent}-c`, i), author: txt(c.author), text: txt(c.text), created: str(c.created) }));
}

export const META_KEYS: readonly (keyof TitleMeta)[] = ['title', 'credit', 'author', 'source', 'draftDate', 'contact'];

/**
 * Title page metadata: known fields must be text (numbers are turned into text, anything else
 * keeps the default). Unknown text fields are kept – a newer version of the app may have added them.
 */
function normalizeMeta(raw: unknown): TitleMeta {
  const out: TitleMeta & Record<string, string> = { ...emptyMeta() };
  if (!isObj(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if ((META_KEYS as readonly string[]).includes(k)) {
      if (typeof v === 'string' || typeof v === 'number') out[k] = txt(v);
    } else if (typeof v === 'string') out[k] = txt(v);
  }
  return out;
}

/** A beat of the old freeform canvas (before the timeline): converted on load. */
interface LegacyBeat {
  id?: string;
  kind?: BeatKind;
  title?: string;
  text?: string;
  color?: string;
  x?: number;
  y?: number;
  image?: string;
  sceneId?: string;
  comments?: unknown;
}

/** Only an embedded image, as in the Bible: a URL would be fetched from another server when shown. */
const isEmbeddedImage = (v: unknown) => str(v).startsWith('data:image/');

const LEGACY_LANES: Partial<Record<BeatKind, string>> = { plot: 'Děj', character: 'Postavy', location: 'Lokace', note: 'Poznámky', image: 'Poznámky' };

/** Freeform canvas -> timeline: act banners become acts (left to right), other beats keep their left-to-right order in lanes by kind. */
function migrateLegacyBoard(old: LegacyBeat[]): BeatBoardData {
  const board = emptyBoard();
  const actBeats = old.filter((x) => x.kind === 'act').sort((a, b) => num(a.x, 0) - num(b.x, 0));
  if (actBeats.length) {
    const n = actBeats.length;
    board.acts = actBeats.map((a, i) => ({
      id: str(a.id) || `act${i + 1}`,
      name: txt(a.title) || `Akt ${i + 1}`,
      color: ACT_COLORS[i % ACT_COLORS.length],
      length: n === 3 ? [25, 50, 25][i] : Math.round((100 / n) * 10) / 10,
    }));
  }
  const total = board.acts.reduce((s, a) => s + a.length, 0);
  const rest = old.filter((x) => x.kind !== 'act');
  const lanes: StoryLane[] = [];
  const laneFor = (kind: BeatKind | undefined) => {
    const name = LEGACY_LANES[kind ?? 'note'] ?? 'Poznámky';
    let l = lanes.find((x) => x.name === name);
    if (!l) lanes.push((l = { id: `lane-${kind === 'image' ? 'note' : (kind ?? 'note')}`, name, color: LANE_COLORS[lanes.length % LANE_COLORS.length] }));
    return l;
  };
  const xs = rest.map((x) => num(x.x, 0));
  const minX = Math.min(...xs, 0);
  const span = Math.max(1, Math.max(...xs, 0) - minX);
  board.beats = rest
    .sort((a, b) => num(a.x, 0) - num(b.x, 0) || num(a.y, 0) - num(b.y, 0))
    .map((x) => {
      const kind = BEAT_KINDS.includes(x.kind as BeatKind) ? (x.kind as BeatKind) : 'note';
      const id = str(x.id) || `beat-${num(x.x, 0)}-${num(x.y, 0)}`;
      const beat: Beat = {
        id,
        title: txt(x.title) || (kind === 'image' ? 'Obrázek' : ''),
        text: txt(x.text),
        color: x.color && x.color !== BEAT_KIND_COLORS[kind] ? str(x.color) : '',
        laneId: laneFor(kind).id,
        start: Math.round(((num(x.x, 0) - minX) / span) * total * 0.92 * 2) / 2,
        length: 4,
        comments: normalizeComments(x.comments, id),
      };
      if (isEmbeddedImage(x.image)) beat.image = str(x.image);
      if (x.sceneId) beat.sceneId = str(x.sceneId);
      return beat;
    });
  if (lanes.length) board.lanes = lanes;
  return board;
}

/** Validates the Beat Board (also used for data coming from collaborators). */
export function normalizeBoard(raw: unknown): BeatBoardData {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Partial<BeatBoardData>;
  const rawBeats = Array.isArray(b.beats) ? (b.beats as unknown[]) : [];
  // Old freeform canvas file (beats with x / y, no acts / lanes).
  if (!Array.isArray(b.acts) && !Array.isArray(b.lanes)) {
    const legacy = rawBeats.filter((x): x is LegacyBeat => !!x && typeof x === 'object' && 'kind' in (x as object));
    const board = legacy.length ? migrateLegacyBoard(legacy) : emptyBoard();
    // The old canvas' x / y are not taken over (D-050); canvas data is unknown unless present.
    board.canvas = normalizeCanvas(b.canvas, board.beats, board.acts);
    return board;
  }
  const acts: StoryAct[] = (Array.isArray(b.acts) ? (b.acts as Partial<StoryAct>[]) : [])
    .filter((a) => a && typeof a === 'object')
    .map((a, i) => ({
      id: str(a.id) || autoId('act', i),
      name: txt(a.name),
      color: str(a.color) || ACT_COLORS[i % ACT_COLORS.length],
      length: Math.max(1, num(a.length, 25)),
    }));
  const lanes: StoryLane[] = cleanAka(
    (Array.isArray(b.lanes) ? (b.lanes as Partial<StoryLane>[]) : [])
      .filter((l) => l && typeof l === 'object')
      .map((l, i) => ({ id: str(l.id) || autoId('lane', i), name: txt(l.name), color: str(l.color) || LANE_COLORS[i % LANE_COLORS.length], aka: l.aka })),
  );
  const def = emptyBoard();
  if (!acts.length) acts.push(...def.acts);
  if (!lanes.length) lanes.push(...def.lanes);
  const laneIds = new Set(lanes.map((l) => l.id));
  const beats: Beat[] = (rawBeats as Partial<Beat>[])
    .filter((x) => x && typeof x === 'object')
    .map((x, i) => {
      const id = str(x.id) || autoId('beat', i);
      const beat: Beat = {
        id,
        title: txt(x.title),
        text: txt(x.text),
        color: str(x.color),
        laneId: laneIds.has(str(x.laneId)) ? str(x.laneId) : lanes[0].id,
        start: Math.max(0, num(x.start, 0)),
        length: Math.max(0.5, num(x.length, 4)),
        comments: normalizeComments(x.comments, id),
      };
      if (isEmbeddedImage(x.image)) beat.image = str(x.image);
      if (x.sceneId) beat.sceneId = str(x.sceneId);
      return beat;
    });
  const v = (isObj(b.view) ? b.view : {}) as Partial<BeatBoardData['view']>;
  const view: BeatBoardData['view'] = { mode: v.mode === 'acts' || v.mode === 'canvas' || v.mode === 'treatment' ? v.mode : 'timeline', zoom: Math.max(0, num(v.zoom, 0)) };
  const cv = normalizeCanvasView(v.canvas);
  if (cv) view.canvas = cv;
  return { acts, lanes, beats, canvas: normalizeCanvas(b.canvas, beats, acts), view };
}

// ------------------------------------------------------------------ one list of story lines (#196, D-132)

/** The level from which a project's story lines are one list (`rev.rw` / the shared `f/rw`, D-132). */
export const LINES_LEVEL = 5;
/** At most this many aliases a line keeps, each at most this long. */
export const AKA_MAX = 64;
const AKA_LEN = 200;

/**
 * A line's aliases, validated (also from collaborators): strings 1…200 long, safe as keys, never the id
 * of a line and never an alias an earlier line already has (so every id / alias names one line only –
 * the line's own id wins); at most 16. The line's own id only as the first alias – it keeps the line's
 * scene key when lines merged into it bring theirs. None = no `aka` at all (a board without aliases stays).
 */
function cleanAka(lanes: (Omit<StoryLane, 'aka'> & { aka?: unknown })[]): StoryLane[] {
  const ids = new Set(lanes.map((l) => l.id));
  const taken = new Set<string>();
  return lanes.map(({ aka, ...lane }) => {
    const out: string[] = [];
    if (Array.isArray(aka))
      for (const a of aka as unknown[]) {
        if (out.length >= AKA_MAX) break;
        if (typeof a !== 'string' || !a || a.length > AKA_LEN || !safeKey(a) || taken.has(a)) continue;
        if (ids.has(a) && !(a === lane.id && !out.length)) continue;
        taken.add(a);
        out.push(a);
      }
    return out.length ? { ...lane, aka: out } : lane;
  });
}

/** A line's name for pairing the two old lists: NFC, trimmed, one space, lower case; '' = never paired. */
export const lineKey = (name: string): string => name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();

/** What a scene of this line gets written as its line (`Block.color`): the first alias, else the id. */
export const sceneKey = (l: StoryLane): string => l.aka?.[0] ?? l.id;

/** Every id / alias -> its line (ids first, so after validation each names one line). */
export function lineMap(lanes: readonly StoryLane[]): Map<string, StoryLane> {
  const m = new Map<string, StoryLane>();
  for (const l of lanes) if (!m.has(l.id)) m.set(l.id, l);
  for (const l of lanes) for (const a of l.aka ?? []) if (!m.has(a)) m.set(a, l);
  return m;
}

/** The line a scene's `color` (or a beat's `laneId`) names, by id or alias; undefined = none. */
export const laneOf = (lanes: readonly StoryLane[], key: string | undefined): StoryLane | undefined =>
  key ? lineMap(lanes).get(key) : undefined;

/**
 * The old list of plot lines, derived (D-132): written for older apps, which show it read-only. Never
 * read as the truth once the project is one list – the lines are `beatBoard.lanes`.
 */
export const plotMirror = (lanes: readonly StoryLane[]): PlotLine[] => lanes.map((l) => ({ id: sceneKey(l), name: l.name, color: l.color, m: 1 }));

/**
 * Joins the script's plot lines into the Beat Board's lines (#196, D-132) – the same on every device and
 * a no-op on its own result. A plot line that already is a line (its id is a line's id or alias) is left;
 * another one is paired with the first free line of the same name (by `lineKey`, 1 : 1 in order, empty
 * names never) and becomes its alias – the line keeps its name and colour; an unpaired one becomes a new
 * line with its own id (order: the board's lines, then these). Nothing is deleted, no id is rewritten.
 * Once joined (`migrated`), the plot lines are only a mirror: an entry no line has is taken over only when a
 * scene uses it and an older app wrote it (no mark `m`), so a stale mirror never brings a deleted line back.
 * Pairing is linear (a map by name), also for a huge list from a collaborator.
 */
export function unifyLines(plotLines: readonly PlotLine[], lanes: readonly StoryLane[], blocks: readonly Block[], migrated: boolean): StoryLane[] {
  const owner = lineMap(lanes);
  const used = migrated ? new Set(blocks.filter((b) => b.type === 'scene' && b.color).map((b) => b.color!)) : null;
  const seen = new Set<string>();
  const pending: PlotLine[] = [];
  for (const pl of plotLines) {
    if (seen.has(pl.id)) continue;
    seen.add(pl.id);
    if (owner.has(pl.id)) continue;
    if (used && (pl.m === 1 || !used.has(pl.id))) continue;
    if (!safeKey(pl.id) || pl.id.length > AKA_LEN) continue;
    pending.push(pl);
  }
  const out: StoryLane[] = lanes.map((l) => (l.aka ? { ...l, aka: [...l.aka] } : { ...l }));
  if (!pending.length) return out;
  const plotIds = new Set(plotLines.map((x) => x.id));
  /** Free lines by name, in order; each taken once (the queue's head moves on). */
  const free = new Map<string, StoryLane[]>();
  for (const l of out) {
    if (l.aka?.length || plotIds.has(l.id)) continue;
    const k = lineKey(l.name);
    if (!k) continue;
    const q = free.get(k);
    if (q) q.push(l);
    else free.set(k, [l]);
  }
  const added: StoryLane[] = [];
  for (const pl of pending) {
    const k = lineKey(pl.name);
    const lane = k ? free.get(k)?.shift() : undefined;
    if (lane) {
      lane.aka = [pl.id];
    } else added.push({ id: pl.id, name: pl.name, color: pl.color || LANE_COLORS[(out.length + added.length) % LANE_COLORS.length] });
  }
  return [...out, ...added];
}

/**
 * The two lists as an older app had them, by the board they were joined into (D-132) – kept in memory only,
 * so prints this device stored before the update (`synced:` / `wrote:`, F6b) can still be compared: the
 * update itself is never a reason for a conflict copy. Only while the lines are as joined (`after`).
 */
const linesBefore = new WeakMap<BeatBoardData, { plotLines: PlotLine[]; lanes: StoryLane[]; after: string }>();

/** The lists before the join of a board read from an older app's data; undefined = none or changed since. */
export function linesBeforeJoin(b: BeatBoardData): { plotLines: PlotLine[]; lanes: StoryLane[] } | undefined {
  const r = linesBefore.get(b);
  return r && r.after === JSON.stringify(b.lanes) ? r : undefined;
}

/** The board's lines were joined from an older app's two lists just now (D-132): something changed. */
export function linesJoined(b: BeatBoardData): boolean {
  const r = linesBeforeJoin(b);
  return !!r && JSON.stringify(r.lanes) !== JSON.stringify(b.lanes);
}

/** Keys that must never become own properties of a plain object (prototype pollution). */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** Own property only – a beat id like "constructor" must not find Object.prototype's. */
export const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** Whether a beat id can be used as a key of the canvas records. */
export const safeKey = (k: string): boolean => !UNSAFE_KEYS.has(k);
const CARD_TYPE_RE = /^[a-z][a-z0-9-]{0,23}$/;

/** A valid canvas position (whole numbers within ±CANVAS_LIMIT) or null. */
export function cleanPos(v: unknown): CanvasPos | null {
  if (!isObj(v)) return null;
  const { x, y } = v;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const c = (n: number) => Math.round(Math.max(-CANVAS_LIMIT, Math.min(CANVAS_LIMIT, n))) + 0; // + 0: no -0
  return { x: c(x), y: c(y) };
}

/**
 * Validates canvas data (also from collaborators). A missing / non-object section stays undefined
 * (unknown); entries of beats that don't exist, broken positions and invalid types are left out of
 * the local copy only – the shared document is never rewritten by validation (D-021).
 */
function normalizeCanvas(raw: unknown, beats: Beat[], acts: StoryAct[]): BeatCanvas {
  const c = isObj(raw) ? raw : {};
  const ids = new Set(beats.map((x) => x.id));
  const out: BeatCanvas = {};
  if (isObj(c.pos)) {
    const pos: Record<string, CanvasPos> = {};
    for (const k of Object.keys(c.pos)) {
      if (!safeKey(k) || !ids.has(k)) continue;
      const p = cleanPos(c.pos[k]);
      if (p) pos[k] = p;
    }
    out.pos = pos;
  }
  if (isObj(c.type)) {
    const type: Record<string, string> = {};
    for (const k of Object.keys(c.type)) {
      const t = c.type[k];
      if (!safeKey(k) || !ids.has(k) || typeof t !== 'string' || !CARD_TYPE_RE.test(t) || t === DEFAULT_CARD_TYPE) continue;
      type[k] = t;
    }
    out.type = type;
  }
  if (isObj(c.links)) {
    const links: Record<string, CanvasLink> = {};
    for (const k of Object.keys(c.links)) {
      const l = cleanLink(c.links[k], ids);
      if (safeKey(k) && k.length <= 64 && l) links[k] = l;
    }
    out.links = links;
  }
  if (isObj(c.scenes)) {
    const scenes: Record<string, string[]> = {};
    for (const k of Object.keys(c.scenes)) {
      const v = cleanSceneList(c.scenes[k]);
      if (safeKey(k) && ids.has(k) && v.length) scenes[k] = v;
    }
    out.scenes = scenes;
  }
  if (isObj(c.chrono)) {
    const chrono: Record<string, ChronoEntry> = {};
    for (const k of Object.keys(c.chrono)) {
      const v = cleanChrono(c.chrono[k]);
      if (safeKey(k) && ids.has(k) && v) chrono[k] = v;
    }
    out.chrono = chrono;
  }
  if (isObj(c.seq)) {
    // At most SEQ_MAX, chosen by sorted id: every client keeps the same ones (never by arrival order).
    const actIds = new Set(acts.map((a) => a.id));
    const seq: Record<string, SeqEntry> = {};
    let n = 0;
    for (const k of Object.keys(c.seq).sort()) {
      if (n >= SEQ_MAX) break;
      const v = cleanSeq(c.seq[k], actIds);
      if (!safeKey(k) || k.length > KEY_MAX || !v) continue;
      seq[k] = v;
      n++;
    }
    out.seq = seq;
  }
  if (isObj(c.tags)) {
    const tags: Record<string, BeatTags> = {};
    for (const k of Object.keys(c.tags)) {
      const v = cleanTags(c.tags[k]);
      if (safeKey(k) && ids.has(k) && v) tags[k] = v;
    }
    out.tags = tags;
  }
  if (isObj(c.work)) {
    // Marks of cards, acts and sequences that exist (#348, D-174), as the tags.
    const actIds = new Set(acts.map((a) => a.id));
    const has = (k: string) => (k[0] === 'c' ? ids.has(k.slice(2)) : k[0] === 'a' ? actIds.has(k.slice(2)) : !!out.seq && hasOwn(out.seq, k.slice(2)));
    out.work = cleanMarks(c.work, true, has);
  }
  return out;
}

// ------------------------------------------------------------------ tags of cards (#256, D-143; see beattags.ts)

/** The story value's charge of a card (D-143): positive, negative, mixed. */
export type StoryValue = '+' | '-' | '+-';
export const STORY_VALUES: readonly StoryValue[] = ['+', '-', '+-'];

/** Structural roles of a card (D-143), in story order: key -> label. */
export const STORY_ROLES: readonly { id: string; label: string }[] = [
  { id: 'setup', label: 'Expozice' },
  { id: 'inciting', label: 'Rozbuška' },
  { id: 'turn1', label: 'Zlom 1. aktu' },
  { id: 'midpoint', label: 'Střed' },
  { id: 'crisis', label: 'Nejhorší chvíle' },
  { id: 'turn2', label: 'Zlom 2. aktu' },
  { id: 'climax', label: 'Vyvrcholení' },
  { id: 'resolution', label: 'Rozuzlení' },
];
/** A role key (also one a newer app may write): kept when well-formed. */
const ROLE_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** At most this many further lines and Bible entities a card keeps (D-143). */
export const TAG_LINES_MAX = 30;
export const TAG_ENTITIES_MAX = 100;
/** The write level of a project with at least one tagged card: older apps open it read-only (D-143). */
export const TAGS_LEVEL = 7;

/** Distinct ids (strings of 1–64 characters, not unsafe keys), at most `max`; a huge list isn't walked through. */
function cleanIdList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) return [];
  const out = new Set<string>();
  for (const x of v) {
    if (typeof x === 'string' && x && x.length <= 64 && safeKey(x)) out.add(x);
    if (out.size >= max) break;
  }
  return [...out];
}

/**
 * A card's valid tags or null when none is left (also from collaborators): lists of distinct ids, a value
 * of STORY_VALUES, a well-formed role key. Ids of lines or entities that don't exist are kept (shown as
 * nothing – a colleague may have deleted the line, an undo brings it back). Idempotent.
 */
export function cleanTags(v: unknown): BeatTags | null {
  if (!isObj(v)) return null;
  const out: BeatTags = {};
  const l = cleanIdList(v.l, TAG_LINES_MAX);
  if (l.length) out.l = l;
  const e = cleanIdList(v.e, TAG_ENTITIES_MAX);
  if (e.length) out.e = e;
  if (STORY_VALUES.includes(v.v as StoryValue)) out.v = v.v as StoryValue;
  if (typeof v.r === 'string' && ROLE_RE.test(v.r)) out.r = v.r;
  return Object.keys(out).length ? out : null;
}

/** Whether a project has a tagged card (then its write level is TAGS_LEVEL, D-143). */
export const hasTags = (b: BeatBoardData): boolean => !!b.canvas.tags && Object.keys(b.canvas.tags).length > 0;

// ------------------------------------------------------------------ sequences (#253, D-142; see sequences.ts)

/** At most this many sequences a project keeps, each name at most this long (D-142). */
export const SEQ_MAX = 200;
export const SEQ_NAME_MAX = 80;
/** Minutes: a sequence is at least this long; start and length at most SEQ_SPAN_MAX. */
export const SEQ_MIN_LENGTH = 0.5;
const SEQ_SPAN_MAX = 100_000;
/** The write level of a project with at least one sequence: older apps open it read-only (D-142). */
export const SEQ_LEVEL = 6;

/** A sequence name: one line, at most SEQ_NAME_MAX characters, no invisible characters (D-120). */
export function cleanSeqName(s: string): string {
  return cleanShortText(s, SEQ_NAME_MAX);
}

/**
 * A valid sequence or null (also from collaborators): an act that exists, finite start ≥ 0 and length ≥
 * SEQ_MIN_LENGTH (rounded to 0.01 min), a name cleaned like other short labels (empty = none). Idempotent.
 */
export function cleanSeq(v: unknown, actIds: ReadonlySet<string>): SeqEntry | null {
  if (!isObj(v)) return null;
  const { a, s, l, n } = v;
  if (typeof a !== 'string' || !actIds.has(a)) return null;
  if (typeof s !== 'number' || typeof l !== 'number' || !Number.isFinite(s) || !Number.isFinite(l)) return null;
  const r = (x: number) => Math.round(x * 100) / 100 + 0;
  const start = r(Math.min(SEQ_SPAN_MAX, Math.max(0, s)));
  const length = r(Math.min(SEQ_SPAN_MAX, Math.max(SEQ_MIN_LENGTH, l)));
  const name = typeof n === 'string' ? cleanSeqName(n) : '';
  return name ? { a, s: start, l: length, n: name } : { a, s: start, l: length };
}

/** Whether a project has a sequence (then its write level is SEQ_LEVEL, D-142). */
export const hasSequences = (b: BeatBoardData): boolean => !!b.canvas.seq && Object.keys(b.canvas.seq).length > 0;

/** Further scenes of a card (D-112): distinct ids of scene headings (strings up to 64 characters), at most 50. */
export function cleanSceneList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out = new Set<string>();
  for (const x of v) {
    if (typeof x === 'string' && x && x.length <= 64) out.add(x);
    if (out.size >= SCENE_LIST_MAX) break; // a huge list from a collaborator is not walked through
  }
  return [...out];
}

// ------------------------------------------------------------------ chronology (#167, D-119; see chrono.ts)

/** Digits of the order keys, in their sort order (ASCII order = string comparison). */
export const KEY_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** At most this long (a key from a collaborator is validated against it, see cleanChrono). */
export const KEY_MAX = 64;
/** Longest label of a card in the chronology (characters as the user sees them, D-120). */
export const CHRONO_LABEL_MAX = 40;
/** Longest label of a link (characters as the user sees them, D-120). */
export const LINK_LABEL_MAX = 60;

const KEY_RE = new RegExp(`^[${KEY_DIGITS}]{1,${KEY_MAX}}$`);
/** A valid order key: only key digits, at most KEY_MAX, not ending with the lowest digit. */
export const isKey = (v: unknown): v is string => typeof v === 'string' && KEY_RE.test(v) && !v.endsWith(KEY_DIGITS[0]);

/** One line, at most CHRONO_LABEL_MAX characters as the user sees them, no invisible characters (D-120). */
export function cleanChronoLabel(s: string): string {
  return cleanShortText(s, CHRONO_LABEL_MAX);
}

/** A stored entry, validated (null = broken: left out of the local copy only, D-021). */
export function cleanChrono(v: unknown): ChronoEntry | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { o, l } = v as { o?: unknown; l?: unknown };
  if (!isKey(o)) return null;
  const out: ChronoEntry = { o };
  if (typeof l === 'string') {
    const c = cleanChronoLabel(l);
    if (c) out.l = c;
  }
  return out;
}

/** At most this many further scenes per card (D-112). */
export const SCENE_LIST_MAX = 50;

/**
 * A valid causal link or null: both cards exist (an open setup has no `t`), no link to itself, a
 * well-formed kind ('cause' is the default and not stored), a label of at most LINK_LABEL_MAX characters.
 */
export function cleanLink(v: unknown, ids: ReadonlySet<string>): CanvasLink | null {
  if (!isObj(v)) return null;
  const { f, t, k, l } = v;
  if (typeof f !== 'string' || !safeKey(f) || !ids.has(f)) return null;
  if (k !== undefined && (typeof k !== 'string' || !CARD_TYPE_RE.test(k))) return null;
  const out: CanvasLink = { f };
  if (t === undefined) {
    // Only a setup (or a kind of a newer app version) may wait for its other end.
    if (k === undefined || k === 'cause') return null;
  } else {
    if (typeof t !== 'string' || !safeKey(t) || !ids.has(t) || t === f) return null;
    out.t = t;
  }
  if (k !== undefined && k !== 'cause') out.k = k;
  // As cleanLabel (links.ts): one line, LINK_LABEL_MAX characters, no invisible characters (D-120).
  const label = typeof l === 'string' ? cleanShortText(l, LINK_LABEL_MAX) : '';
  if (label) out.l = label;
  return out;
}

function normalizeCanvasView(raw: unknown): CanvasView | null {
  if (!isObj(raw)) return null;
  const { x, y, zoom } = raw;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof zoom !== 'number' || ![x, y, zoom].every(Number.isFinite)) return null;
  return { x, y, zoom: Math.max(0.1, Math.min(4, zoom)) };
}

function normalizeNotes(raw: unknown): ScriptNote[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Partial<ScriptNote>[])
    .filter((n) => isObj(n) && str(n.blockId))
    .map((n, i) => {
      const id = str(n.id) || autoId('note', i);
      return {
        id,
        blockId: str(n.blockId),
        start: Math.max(0, num(n.start, 0)),
        end: Math.max(0, num(n.end, 0)),
        quote: str(n.quote),
        tag: str(n.tag),
        text: txt(n.text),
        author: txt(n.author),
        created: str(n.created),
        draft: txt(n.draft),
        resolved: !!n.resolved,
        replies: normalizeComments(n.replies, id),
      };
    });
}

/** Limits of a conflict record's versions (D-037: an image up to 256 kB; a value 16 kB; a text excerpt). */
export const CONFLICT_LIMITS = { value: 16_384, image: 262_144, text: 2_000, short: 300 } as const;
const CONFLICT_ID_RE = /^[a-z0-9][a-z0-9_-]{3,63}$/;
const CONFLICT_KIND_RE = /^[a-z][a-z0-9-]{0,23}$/;
const STATE_RANK: Record<ConflictState, number> = { open: 0, resolved: 1, gone: 2 };
const ISO_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;

/** Higher of two conflict states (they only move forward). */
export function laterState(a: ConflictState, b: ConflictState): ConflictState {
  return STATE_RANK[a] >= STATE_RANK[b] ? a : b;
}

/**
 * Validates the merge conflict list. Never throws (a broken record from a collaborator must not stop
 * syncing): a record that is not usable is left out, an unknown state counts as open, a version over
 * the limit is left out and marked `cut`. The same id twice: the later state, the first content.
 * Sorted by id. Empty / absent -> undefined (the section is left out).
 */
export function normalizeConflicts(raw: unknown): MergeConflict[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = new Map<string, MergeConflict>();
  const short = (v: unknown) => (typeof v === 'string' && v.length <= CONFLICT_LIMITS.short ? v : undefined);
  for (const x of raw as unknown[]) {
    if (!isObj(x) || typeof x.id !== 'string' || !CONFLICT_ID_RE.test(x.id) || UNSAFE_KEYS.has(x.id)) continue;
    const state: ConflictState = CONFLICT_STATES.includes(x.state as ConflictState) ? (x.state as ConflictState) : 'open';
    const prev = out.get(x.id);
    if (prev) {
      prev.state = laterState(prev.state, state);
      if ((prev.state === 'resolved' || prev.state === 'gone') && !prev.res?.chosen && isObj(x.res)) {
        const r = cleanRes(x.res);
        if (Object.keys(r).length) prev.res = r;
      }
      continue;
    }
    const c: MergeConflict = { id: x.id, state };
    if (typeof x.kind === 'string' && CONFLICT_KIND_RE.test(x.kind)) c.kind = x.kind;
    if (isObj(x.place)) {
      const col = short(x.place.col);
      const item = short(x.place.item);
      const field = short(x.place.field);
      if (col !== undefined && item !== undefined && field !== undefined) c.place = { col, item, field };
    }
    const limit = c.kind === 'image' ? CONFLICT_LIMITS.image : c.kind === 'text' ? CONFLICT_LIMITS.text : CONFLICT_LIMITS.value;
    // Versions of a text outside the script are cleaned as that text is (D-120): the record still
    // matches the field and its marker, and "use the other version" writes no invisible characters.
    // The script's own text (blocks), images and copies stay as they are.
    const clean = !!c.place && c.place.col !== 'blocks' && c.kind !== 'image' && c.kind !== 'copy' ? stripInvisible : (s: string) => s;
    if (typeof x.kept === 'string') {
      if (x.kept.length <= limit) c.kept = clean(x.kept);
      else c.cut = true;
    }
    if (typeof x.other === 'string') {
      if (x.other.length <= limit) c.other = clean(x.other);
      else c.cut = true;
    }
    if (x.cut === true) c.cut = true;
    if (x.onDevice === true) c.onDevice = true;
    if (isObj(x.copy)) {
      const file = short(x.copy.file);
      // A local file's copy is known by its id too (#29): an older version may have rewritten its source to 'drive'.
      if (file !== undefined) c.copy = { file, src: x.copy.src === 'shared' || x.copy.src === 'file' ? x.copy.src : c.id.endsWith('-file') ? 'file' : 'drive' };
    }
    if (typeof x.at === 'string' && ISO_RE.test(x.at)) c.at = x.at;
    const by = short(x.by);
    if (by && stripInvisible(by)) c.by = stripInvisible(by);
    if ((state === 'resolved' || state === 'gone') && isObj(x.res)) {
      const r = cleanRes(x.res);
      if (Object.keys(r).length) c.res = r;
    }
    out.set(c.id, c);
  }
  // A deleted record's trace: id + state + the chosen version (D-065) – the same conflict found again
  // with that version stays decided.
  const list = [...out.values()].map((c): MergeConflict => (c.state === 'gone' ? { id: c.id, state: c.state, ...(c.res?.chosen ? { res: { chosen: c.res.chosen } } : {}) } : c));
  if (!list.length) return undefined;
  return list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function cleanRes(r: Record<string, unknown>): NonNullable<MergeConflict['res']> {
  const out: NonNullable<MergeConflict['res']> = {};
  if (typeof r.at === 'string' && ISO_RE.test(r.at)) out.at = r.at;
  if (typeof r.by === 'string' && r.by.length <= CONFLICT_LIMITS.short && stripInvisible(r.by)) out.by = stripInvisible(r.by);
  if (r.how === 'kept' || r.how === 'other' || r.how === 'edited') out.how = r.how;
  if (typeof r.chosen === 'string' && /^[a-z0-9]{1,32}$/.test(r.chosen)) out.chosen = r.chosen;
  return out;
}

/** A write level (`rev.rw`, D-099) that can't be read: as if a newer app set it – the project stays read-only. */
export const RW_UNREADABLE = 1001;

/**
 * The save stamp; a writer's level (D-098) only as a whole number 2…1000, never added. The lowest level
 * that may write the project (`rw`, D-099): 2…1000 kept, 1 = anyone (dropped), anything else there
 * (damaged) = RW_UNREADABLE – never taken for "anyone may write".
 */
/** How many writers a save stamp keeps (#554): one dropped (more others since) – merged cautiously, nothing lost. */
export const REV_ANC_MAX = 200;
/** A save's id (#554): its writer and number. */
const SAVE_ID = /^[a-z0-9]{6,24}\.\d{1,9}$/;
/** A writer's id (#554). */
const WRITER_ID = /^[a-z0-9]{6,24}$/;

export function normalizeRev(r: NonNullable<Project['rev']>): NonNullable<Project['rev']> {
  const out: NonNullable<Project['rev']> = { updatedAt: num(r.updatedAt, 0), version: Math.max(0, Math.floor(num(r.version, 0))) };
  // The saves it comes from (#554): unreadable ids are left out (a version not known to follow merges cautiously).
  if (typeof r.id === 'string' && SAVE_ID.test(r.id)) out.id = r.id;
  if (r.anc && typeof r.anc === 'object' && !Array.isArray(r.anc)) {
    const anc: Record<string, number> = {};
    let n = 0;
    for (const [w, v] of Object.entries(r.anc as Record<string, unknown>)) {
      if (n >= REV_ANC_MAX) break;
      if (!WRITER_ID.test(w) || typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 999_999_999) continue;
      anc[w] = v;
      n++;
    }
    if (n) out.anc = anc;
  }
  const lv = r.lv;
  if (typeof lv === 'number' && Number.isInteger(lv) && lv >= 2 && lv <= 1000) out.lv = lv;
  const rw: unknown = r.rw;
  if (rw !== undefined) {
    const ok = typeof rw === 'number' && Number.isInteger(rw) && rw >= 1 && rw <= 1000;
    if (!ok) out.rw = RW_UNREADABLE;
    else if (rw >= 2) out.rw = rw;
  }
  return out;
}

/** Readable JSON of something else (a damaged file is told by its SyntaxError: damagedFileText of neterror.ts, #659). */
export const NOT_A_PROJECT = 'Soubor jde přečíst, ale není to projekt EZDraftu. Soubory projektů obvykle končí na .aidraft.json.';

/**
 * Validates and fills in a project loaded from JSON. The story lines are joined into one list (D-132) –
 * as a project of an older app (its plot lines are lines) unless `linesMigrated` (a shared document's
 * `f/rw`) or the stamp's write level says the project already is one list. The stamp is never changed.
 */
export function normalizeProject(raw: unknown, opts: { linesMigrated?: boolean } = {}): Project {
  const p = raw as Partial<Project> | null;
  if (!p || typeof p !== 'object' || !Array.isArray(p.blocks)) {
    throw new Error(NOT_A_PROJECT);
  }
  const blocks: Block[] = [];
  (p.blocks as unknown[]).forEach((b, i) => {
    if (!isObj(b) || !ELEMENT_TYPES.includes(b.type as ElementType)) return;
    const block: Block = {
      id: str(b.id) || autoId('block', i),
      type: b.type as ElementType,
      text: str(b.text),
    };
    if (str(b.synopsis)) block.synopsis = str(b.synopsis);
    if (str(b.color)) block.color = str(b.color);
    // Dual dialogue (#350, D-170): only on a cue.
    if (b.dual === 1 && block.type === 'character') block.dual = 1;
    // An image paragraph's picture (#359, D-177); a broken reference leaves a placeholder, never a lost paragraph.
    const img = block.type === 'image' ? cleanBlockImage(b.img) : undefined;
    if (img) block.img = img;
    blocks.push(block);
  });
  const plotLines = (Array.isArray(p.plotLines) ? (p.plotLines as unknown[]) : [])
    .filter(isObj)
    .map((x): PlotLine => ({ id: str(x.id), name: txt(x.name), color: str(x.color), ...(x.m === 1 ? { m: 1 as const } : {}) }))
    .filter((x) => x.id);
  const noteTags = (Array.isArray(p.noteTags) ? (p.noteTags as unknown[]) : [])
    .filter(isObj)
    .map((t, i) => ({ id: str(t.id) || autoId('tag', i), name: txt(t.name), color: str(t.color) || '#9a9ca8' }));
  const beatBoard = normalizeBoard(p.beatBoard);
  const rev = p.rev && typeof p.rev === 'object' ? normalizeRev(p.rev) : undefined;
  const migrated = opts.linesMigrated ?? (rev?.rw ?? 1) >= LINES_LEVEL;
  const lines = plotLines.length ? plotLines : DEFAULT_PLOTLINES.map((x) => ({ ...x }));
  const lanesBefore = beatBoard.lanes;
  beatBoard.lanes = unifyLines(lines, lanesBefore, blocks, migrated);
  if (!migrated) linesBefore.set(beatBoard, { plotLines: lines, lanes: lanesBefore, after: JSON.stringify(beatBoard.lanes) });
  const script: Block[] = blocks.length ? blocks : [{ id: autoId('block', 0), type: 'scene', text: '' }];
  const out: Project = {
    format: 'aidraft',
    version: 1,
    meta: normalizeMeta(p.meta),
    plotLines: plotMirror(beatBoard.lanes),
    pageSize: p.pageSize === 'letter' ? 'letter' : 'a4',
    blocks: script,
    beatBoard,
    noteTags: noteTags.length ? noteTags : DEFAULT_NOTE_TAGS.map((t) => ({ ...t })),
    notes: normalizeNotes(p.notes),
    revisions: normalizeRevisions(p.revisions),
    sceneLock: normalizeLock(p.sceneLock),
    ...(p.share && typeof p.share === 'object' && p.share.pid ? { share: { pid: str(p.share.pid), owner: str(p.share.owner) } } : {}),
    ...(rev ? { rev } : {}),
    bible: normalizeBible(p.bible),
    schedule: normalizeSchedule(p.schedule),
    budget: normalizeBudget(p.budget),
    ...((c) => (c ? { mergeConflicts: c } : {}))(normalizeConflicts(p.mergeConflicts)),
    ...((x) => (x ? { shots: x } : {}))(cleanShots(p.shots)),
    ...((x) => (x ? { shotOpts: x } : {}))(cleanShotOpts(p.shotOpts)),
    ...((x) => (x ? { scriptColors: x } : {}))(cleanScriptColors(p.scriptColors)),
    ...((x) => (x ? { pageLayout: x } : {}))(cleanPageLayout(p.pageLayout)),
    ...((x) => (x ? { research: x } : {}))(cleanResearch(p.research)),
    ...((x) => (x ? { textMarks: x } : {}))(cleanTextMarks(p.textMarks, script)),
    ...((x) => (x ? { pageLock: x } : {}))(cleanPageLock(p.pageLock)),
    ...((x) => (x ? { work: x } : {}))(cleanWork(p.work)),
    ...((x) => (x ? { alts: x } : {}))(cleanAlts(p.alts)),
    ...((x) => (x ? { scriptImages: x } : {}))(cleanScriptImages(p.scriptImages)),
    ...((x) => (x ? { stash: x } : {}))(cleanStash(p.stash)),
    ...((x) => (x ? { branch: x } : {}))(cleanBranchLink(p.branch)),
    ...((x) => (x ? { branches: x } : {}))(cleanBranches(p.branches)),
  };
  // Set one by one (spread into one literal, the union of the optional parts is too complex for tsc).
  const season = cleanSeason(p.season);
  if (season) out.season = season;
  const episode = cleanEpisode(p.episode);
  if (episode) out.episode = episode;
  const translations = cleanTranslations(p.translations);
  if (translations) out.translations = translations;
  // Set after the object (more conditional spreads make a union too complex for TypeScript).
  const chat = cleanChat(p.chat);
  if (chat) out.chat = chat;
  const chatOpts = cleanChatOpts(p.chatOpts);
  if (chatOpts) out.chatOpts = chatOpts;
  return out;
}
