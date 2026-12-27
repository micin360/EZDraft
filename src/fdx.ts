/**
 * Final Draft XML (.fdx) import and export (#177, D-122).
 *
 * The file is untrusted input: a small XML reader of our own (no DOMParser, no network or file access)
 * that refuses any DOCTYPE / ENTITY declaration (no DTD, no external or custom entities – only the one plain
 * DOCTYPE line some programs write at the start of an .fdx is passed over, unread: #680), knows only the
 * five predefined entities and character references to valid XML characters, skips comments, processing
 * instructions and CDATA markers (CDATA text is kept), and stops at the limits below. Only the screenplay
 * is taken: paragraphs by type, the title page, scene summaries and scene numbers – and the ScriptNotes
 * (#601, D-212), apart from the text.
 */
import { isOmittedHeading, lockScenes, sceneLabels } from './scenes';
import { ACT_LINE, ACT_WORD } from './acts';
import { ACT_END_RE, GEOMETRY, SPACE_BEFORE } from './paginate';
import { elementStyle, formatSpec } from './scriptformats';
import { dualPairs } from './dual';
import { fdxTitleRows } from './fdxtitle';
import { expandTemplate, hasHeaderFooter, HF_FIELDS, metaField, type EditField } from './titlepage';
import { flatMarks, fromRuns, wholeRuns, type Run, type Span, type TextMark } from './textmarks';
import { fdxFormat, fdxRunAttrs } from './markcodec';
import { clipGraphemes, clipText, cleanShortText, stripInvisible } from './shorttext';
import { inPair } from './textdiff';
import { DEFAULT_NOTE_TAGS, REVISION_COLORS, uid, type Block, type BlockRevision, type ElementType, type Revision, type RevisionState, type SceneLock, STORED_FORMATS, type StoredFormat, type TitleMeta } from './types';
import { colorName, revisionColorOf, revisionLook } from './revpalette';
import { pluralForm } from './plural';

/** Limits of an imported file. */
export const FDX_LIMITS = { chars: 20 * 1024 * 1024, depth: 64, paragraphs: 200_000, paragraphChars: 200_000, nodes: 1_000_000 };

export class FdxError extends Error {}

/** Revision sets imported from one file (#301). */
export const FDX_REVISIONS_MAX = 100;

/** ScriptNotes kept from one file and characters of one (as the notes of Fountain, D-150). */
export const FDX_NOTES_MAX = 5_000;
export const FDX_NOTE_CHARS = 10_000;

/** A note of an imported file on its way to a ScriptNote: without a range on the whole element. */
export interface ImportedNote {
  blockId: string;
  text: string;
  start?: number;
  end?: number;
  /** Id of a default note tag. */
  tag?: string;
  author?: string;
  /** ISO time. */
  created?: string;
}

/** What of the file's ScriptNotes did not come over as it was (the user is told, importNote). */
export interface FdxNoteLoss {
  /** Over FDX_NOTES_MAX: left out. */
  over: number;
  /** Longer than FDX_NOTE_CHARS: cut. */
  cut: number;
  /** Without a place in the script (its text deleted, on the title page): at the first element. */
  loose: number;
  /** With a colour of its own. */
  colored: number;
  /** Neither a text nor a name, only a type: left out. */
  bare: number;
  /** Nothing in it at all: left out (#680). */
  empty: number;
}

export interface ParsedFdx {
  meta: Partial<TitleMeta>;
  blocks: Block[];
  /**
   * Scene numbers locked from the file, else null: only production numbers (every scene has a unique
   * number and they are not just 1, 2, … N in order – letters, gaps or another order).
   */
  sceneLock: SceneLock | null;
  /** Every scene was numbered 1, 2, … N in order: the same numbers come out unlocked, nothing to say. */
  plainNumbers?: boolean;
  /** What to say about the scene numbers (some missing or repeated), else null. */
  numbersNote?: string | null;
  /** Scenes with a number in the file (shown when not all had one). */
  numbered: number;
  scenes: number;
  /** Paragraphs of a type EZDraft doesn't know, imported as action. */
  unknown: number;
  /** Revision sets marked in the text (#301), else null. */
  revisions?: RevisionState | null;
  /** Bold, italic, underline, strikeout and highlights of the text runs (#353, D-175); none = undefined. */
  textMarks?: TextMark[];
  /**
   * The format template (#356, D-178) the file's element settings are exactly (as EZDraft exports it); none =
   * a film. `otherLayout`: the settings are clearly not a film's, yet no template – the user is told where to
   * choose one (a guess is never applied).
   */
  format?: StoredFormat;
  otherLayout?: boolean;
  /** The ScriptNotes of the file (#601, D-212) in the order of the script; none = undefined. */
  scriptNotes?: ImportedNote[];
  noteLoss?: FdxNoteLoss;
}

/** A cheap check before the real parse (the extension alone is not enough for renamed files). */
export function looksLikeFdx(name: string, content: string): boolean {
  if (/\.fdx$/i.test(name)) return true;
  const head = content.slice(0, 2000).replace(/^\uFEFF/, '').trimStart();
  return head.startsWith('<') && /<FinalDraft[\s>]/.test(head);
}

// ------------------------------------------------------------------ XML reader

export interface XNode {
  name: string;
  attrs: Record<string, string>;
  children: (XNode | string)[];
}

const NAME = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;
/** A name at `at` (sticky match, no copies of the source). */
function nameAt(src: string, at: number): string | null {
  NAME.lastIndex = at;
  const m = NAME.exec(src);
  return m ? m[0] : null;
}
/** Characters allowed in XML 1.0 (besides surrogate pairs, which JavaScript strings carry as such). */
const validChar = (c: number) => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
/** Own keys only: `constructor`, `__proto__` … of Object.prototype are never a known entity or type. */
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
/** Attributes on one element (FDX has a handful). */
const MAX_ATTRS = 64;

function decode(s: string): string {
  return s.replace(/&([^;&\s]{1,12});/g, (all, e: string) => {
    if (own(ENTITIES, e)) return ENTITIES[e];
    const m = /^#(x[0-9a-fA-F]{1,6}|[0-9]{1,7})$/.exec(e);
    // Nothing of the file repeated in the message (it may hold direction characters).
    if (!m) throw new FdxError('Soubor obsahuje neznámou entitu (jen &lt; &gt; &amp; &quot; &apos; a číselné odkazy jsou dovolené).');
    const c = m[1][0] === 'x' ? parseInt(m[1].slice(1), 16) : parseInt(m[1], 10);
    return validChar(c) ? String.fromCodePoint(c) : '';
  });
}

/** The longest DOCTYPE line passed over (Final Draft's has about 80 characters). */
export const DOCTYPE_MAX = 500;

/**
 * The one harmless DOCTYPE of an .fdx (#680): before the root element (only processing instructions, comments and
 * white space may precede it), short, without an internal subset. Passed over, never read: nothing it names is loaded.
 * One step per character, never back; null = none, or one that is not harmless.
 */
function plainDoctype(src: string, start: number): { from: number; to: number } | null {
  const space = (c: string | undefined) => c === ' ' || c === '\n' || c === '\r' || c === '\t';
  let i = start;
  for (;;) {
    while (space(src[i])) i++;
    const close = src.startsWith('<?', i) ? '?>' : src.startsWith('<!--', i) ? '-->' : null;
    if (!close) break;
    const end = src.indexOf(close, i + (close === '-->' ? 4 : 2));
    if (end < 0) return null;
    i = end + close.length;
  }
  const from = i;
  if (!src.startsWith('<!DOCTYPE', from) || !space(src[from + 9])) return null;
  let quote = '';
  for (i = from + 10; i < from + DOCTYPE_MAX && i < src.length; i++) {
    const c = src[i];
    if (c === '<' || c === '[') return null;
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return { from, to: i + 1 };
  }
  return null;
}

/**
 * Parses XML into a tree; throws FdxError on anything unsafe, malformed or over the limits. `doctype`: one plain
 * DOCTYPE before the root is passed over (.fdx only – a Word document never has one).
 */
export function parseXml(src: string, opts: { doctype?: boolean } = {}): XNode {
  if (src.length > FDX_LIMITS.chars) throw new FdxError('Soubor je příliš velký (víc než 20 MB).');
  const root: XNode = { name: '#root', attrs: {}, children: [] };
  const stack: XNode[] = [root];
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  const skip = opts.doctype ? plainDoctype(src, i) : null;
  const declares = (s: string) => /<!DOCTYPE|<!ENTITY/i.test(s);
  if (skip ? declares(src.slice(0, skip.from)) || declares(src.slice(skip.to)) : declares(src)) throw new FdxError('Soubor obsahuje deklaraci DTD nebo entit – takový soubor z bezpečnostních důvodů neotevřu.');
  let nodes = 0;
  const top = () => stack[stack.length - 1];
  const text = (t: string) => {
    if (!t) return;
    // Text counts too (a file of empty instructions between letters would be millions of pieces).
    if (++nodes > FDX_LIMITS.nodes) throw new FdxError('Soubor má příliš mnoho prvků.');
    top().children.push(t);
  };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      text(decode(src.slice(i)));
      break;
    }
    text(decode(src.slice(i, lt)));
    if (lt === skip?.from) i = skip.to;
    else if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end < 0) throw new FdxError('Poškozený soubor (neukončený komentář).');
      i = end + 3;
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end < 0) throw new FdxError('Poškozený soubor (neukončená sekce CDATA).');
      text(src.slice(lt + 9, end));
      i = end + 3;
    } else if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end < 0) throw new FdxError('Poškozený soubor (neukončená instrukce).');
      i = end + 2;
    } else if (src.startsWith('<!', lt)) {
      throw new FdxError('Soubor obsahuje nepodporovanou deklaraci XML.');
    } else if (src[lt + 1] === '/') {
      const end = src.indexOf('>', lt);
      if (end < 0) throw new FdxError('Poškozený soubor (neukončená značka).');
      const name = src.slice(lt + 2, end).trim();
      if (stack.length < 2 || top().name !== name) throw new FdxError('Poškozený soubor (značky do sebe nezapadají).');
      stack.pop();
      i = end + 1;
    } else {
      const tag = nameAt(src, lt + 1);
      if (!tag) throw new FdxError('Poškozený soubor (neplatná značka).');
      const node: XNode = { name: tag, attrs: {}, children: [] };
      let j = lt + 1 + tag.length;
      // Attributes.
      for (;;) {
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === '>' || src.startsWith('/>', j)) break;
        const a = nameAt(src, j);
        if (!a) throw new FdxError('Poškozený soubor (neplatný atribut).');
        if (Object.keys(node.attrs).length >= MAX_ATTRS) throw new FdxError('Poškozený soubor (příliš mnoho atributů).');
        j += a.length;
        while (/\s/.test(src[j] ?? '')) j++;
        if (src[j] !== '=') throw new FdxError('Poškozený soubor (atribut bez hodnoty).');
        j++;
        while (/\s/.test(src[j] ?? '')) j++;
        const q = src[j];
        if (q !== '"' && q !== "'") throw new FdxError('Poškozený soubor (hodnota atributu bez uvozovek).');
        const end = src.indexOf(q, j + 1);
        if (end < 0) throw new FdxError('Poškozený soubor (neukončená hodnota atributu).');
        const value = src.slice(j + 1, end);
        if (value.includes('<')) throw new FdxError('Poškozený soubor (znak < v atributu).');
        node.attrs[a] = decode(value);
        j = end + 1;
      }
      if (++nodes > FDX_LIMITS.nodes) throw new FdxError('Soubor má příliš mnoho prvků.');
      top().children.push(node);
      if (src.startsWith('/>', j)) i = j + 2;
      else {
        if (stack.length > FDX_LIMITS.depth) throw new FdxError('Soubor je příliš hluboce vnořený.');
        stack.push(node);
        i = j + 1;
      }
    }
  }
  if (stack.length !== 1) throw new FdxError('Poškozený soubor (neuzavřené značky).');
  return root;
}

export const kids = (n: XNode, name: string) => n.children.filter((c): c is XNode => typeof c !== 'string' && c.name === name);
export const kid = (n: XNode | undefined, name: string) => (n ? kids(n, name)[0] : undefined);

const cleanRun = (t: string) =>
  t
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');

/**
 * The text of a paragraph: its <Text> runs joined (tabs → spaces, line breaks kept), with the revision
 * each run belongs to (`RevisionID`, #301) as ranges of the joined text. Each run is cleaned on its own,
 * so the ranges match the text.
 */
function paraRuns(p: XNode, oneLine = false): { text: string; revs: [number, number, string][]; fmt: Span[]; len: number } {
  let raw = 0;
  /** The length before line breaks were joined (positions of ScriptNotes count them). */
  let len = 0;
  let text = '';
  const revs: [number, number, string][] = [];
  const fmt: Run[] = [];
  for (const c of p.children) {
    if (typeof c === 'string' || c.name !== 'Text') continue;
    let s = '';
    for (const t of c.children) if (typeof t === 'string') s += t;
    raw += s.length;
    if (raw > FDX_LIMITS.paragraphChars) throw new FdxError('Soubor obsahuje příliš dlouhý odstavec.');
    // Control characters out (line breaks stay), the text as the editor keeps it.
    let t = cleanRun(s);
    len += t.length;
    if (oneLine) t = t.replace(/\n+/g, ' ');
    const rev = (c.attrs.RevisionID ?? c.attrs.Revision ?? '').trim();
    if (t && rev && rev !== '0') {
      const last = revs[revs.length - 1];
      if (last && last[1] === text.length && last[2] === rev) last[1] += t.length;
      else revs.push([text.length, text.length + t.length, rev]);
    }
    // The run's style and highlight (#353), as ranges of the joined text.
    if (t) fmt.push({ t, f: fdxFormat(c.attrs) });
    text += t;
  }
  return { text, revs, fmt: fromRuns(fmt), len };
}
const paraText = (p: XNode) => paraRuns(p).text;

/** Final Draft's revision set names → index into REVISION_COLORS (the industry order, D-169). */
const REV_COLOR: [RegExp, number][] = [
  [/white|bíl/i, 0],
  [/blue|modr/i, 1],
  [/pink|růžov/i, 2],
  [/yellow|žlut/i, 3],
  [/green|zelen/i, 4],
  [/gold|zlat/i, 5],
  [/buff|béžov/i, 6],
  [/salmon|lososov/i, 7],
  [/cherry|třešňov/i, 8],
];

/**
 * Revision sets used in the text → the project's revisions (#301): name from the file (or the colour), colour
 * by the name (else by order, the first one blue), marks as ranges; the file's active set is the current
 * revision, the others locked; Revisions Mode off.
 */
function readRevisions(fd: XNode, marks: Map<string, [number, number, string][]>): RevisionState | null {
  const used = new Set<string>();
  for (const m of marks.values()) for (const r of m) used.add(r[2]);
  if (!used.size) return null;
  const sets = kids(kid(fd, 'Revisions') ?? { name: '', attrs: {}, children: [] }, 'Revision');
  const byId = new Map(sets.map((r) => [(r.attrs.ID ?? '').trim(), r]));
  // At most FDX_REVISIONS_MAX sets (the lowest ids); marks of others are left out (a hostile file, G4).
  const ids = [...used].sort((a, b) => (Number(a) || 0) - (Number(b) || 0) || a.localeCompare(b)).slice(0, FDX_REVISIONS_MAX);
  const date = new Date().toISOString();
  const map = new Map<string, Revision>();
  ids.forEach((id, i) => {
    const name = cleanShortText(byId.get(id)?.attrs.Name ?? '', 60);
    const hit = REV_COLOR.find(([re]) => re.test(name));
    const colorIndex = hit ? hit[1] : i + 1;
    // Its own colour (D-169): by the set's name, else by its order.
    const color = { ...REVISION_COLORS[colorIndex % REVISION_COLORS.length] };
    map.set(id, { id: 'r' + uid(), colorIndex, name: name || colorName(REVISION_COLORS, colorIndex), date, locked: true, color });
  });
  const active = (kid(fd, 'Revisions')?.attrs.ActiveSet ?? '').trim();
  const current = map.get(active) ?? map.get(ids[ids.length - 1])!;
  current.locked = false;
  const out: Record<string, BlockRevision> = {};
  for (const [blockId, m] of marks) {
    const kept = m.filter(([, , id]) => map.has(id)).map(([a, b, id]): [number, number, string] => [a, b, map.get(id)!.id]);
    if (kept.length) out[blockId] = { m: kept };
  }
  return { active: false, current: current.id, list: [...map.values()], marks: out };
}

const TYPE: Record<string, ElementType> = {
  'Scene Heading': 'scene',
  Action: 'action',
  General: 'general',
  Shot: 'shot',
  'Cast List': 'action',
  'New Act': 'act',
  'End of Act': 'act',
  Character: 'character',
  Parenthetical: 'parenthetical',
  Dialogue: 'dialogue',
  Transition: 'transition',
};

/** A parenthetical's text in brackets, as the editor keeps it (#297): „beat“ → „(beat)“; empty stays empty. */
export function inParens(text: string): string {
  const t = text.trim();
  if (!t || (t.startsWith('(') && t.endsWith(')'))) return text;
  return `${t.startsWith('(') ? '' : '('}${t}${t.endsWith(')') ? '' : ')'}`;
}

/**
 * Revision marks of a parenthetical moved onto its text in brackets (inParens): the leading spaces gone, an
 * added „(“ before it; clipped to the new text (a mark on the trimmed spaces only goes).
 */
export function parenRevs(revs: [number, number, string][], raw: string, text: string): [number, number, string][] {
  const lead = raw.length - raw.trimStart().length;
  const min = raw.trim().startsWith('(') ? 0 : 1;
  const shift = min - lead;
  const max = text.length - (raw.trim().endsWith(')') ? 0 : 1);
  const out: [number, number, string][] = [];
  for (const [a, b, r] of revs) {
    const s = Math.max(min, Math.min(max, a + shift));
    const e = Math.max(min, Math.min(max, b + shift));
    if (e > s) out.push([s, e, r]);
  }
  return out;
}

// ------------------------------------------------------------------ ScriptNotes (#601, D-212)

/** Final Draft's note types that are one of EZDraft's default tags (besides the tags' own names). */
const NOTE_TYPES: Record<string, string> = {
  dialogue: 'tdialog',
  structure: 'tstructure',
  character: 'tcharacter',
  question: 'tquestion',
  fix: 'tfix',
};

/** The tag a note's type stands for, else none (the type goes into the text then). */
function noteTag(type: string): string | undefined {
  const t = type.toLocaleLowerCase('cs');
  return own(NOTE_TYPES, t) ? NOTE_TYPES[t] : DEFAULT_NOTE_TAGS.find((x) => x.name.toLocaleLowerCase('cs') === t)?.id;
}

/** „20220511T204924“ (the writer's local time) as an ISO time; anything else = undefined. */
function noteTime(s: string | undefined): string | undefined {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/.exec((s ?? '').trim());
  if (!m) return undefined;
  const [y, mo, d, h, mi, sec] = m.slice(1).map(Number);
  const t = new Date(y, mo - 1, d, h, mi, sec);
  return y >= 1970 && t.getMonth() === mo - 1 && t.getDate() === d && h < 24 && mi < 60 && sec < 60 ? t.toISOString() : undefined;
}

/** A colour the writer chose: neither Final Draft's default (black, its placeholder „#RRRRGGGGBBBB“) nor white. */
const noteColored = (c = ''): boolean => /^#[0-9a-f]+$/i.test(c) && !/^#(0+|f+)$/i.test(c);

/** The lines of a note, read only as far as the limit (never megabytes joined, never a refused file). */
function noteText(n: XNode): { body: string; cut: boolean } {
  // Read a bit more than is kept: what is cleaned away never makes a shortened note look whole.
  const max = FDX_NOTE_CHARS * 2;
  const lines: string[] = [];
  let size = 0;
  let cut = false;
  for (const p of kids(n, 'Paragraph')) {
    if (size > max) {
      cut = true;
      break;
    }
    let line = '';
    for (const c of p.children) {
      if (typeof c === 'string' || c.name !== 'Text') continue;
      for (const t of c.children) {
        if (typeof t !== 'string') continue;
        const room = max - line.length;
        if (t.length > room) cut = true;
        if (room > 0) line += clipText(t, room);
      }
    }
    lines.push(line);
    size += line.length + 1;
  }
  return { body: stripInvisible(cleanRun(lines.join('\n'))).trim(), cut };
}

/** The ScriptNotes under a node, not inside one another; `skip` = an element not entered. */
function notesIn(n: XNode, skip = ''): XNode[] {
  const out: XNode[] = [];
  const stack: XNode[] = [n];
  while (stack.length) {
    const x = stack.pop()!;
    if (x.name === 'ScriptNote') {
      out.push(x);
      continue;
    }
    for (let i = x.children.length - 1; i >= 0; i--) {
      const c = x.children[i];
      if (typeof c !== 'string' && c.name !== skip) stack.push(c);
    }
  }
  return out;
}

/** An element's place in the file's text: paragraphs one after another, one character between them. */
interface Place {
  id: string;
  start: number;
  /** Characters of the paragraph in the file; its text as read and as the element has it. */
  len: number;
  raw: string;
  text: string;
}
type NoteSpot = { p: Place; range?: { start: number; end: number } };

/** The last place starting at or before `pos`, else -1. */
function placeAt(places: readonly Place[], pos: number): number {
  let lo = 0;
  let hi = places.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (places[mid].start <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** `Range="708,712"` of a note: positions in the text of the whole script. */
function noteRange(n: XNode): [number, number] | null {
  const m = /^\s*(\d{1,9})\s*,\s*(\d{1,9})\s*$/.exec(n.attrs.Range ?? '');
  return m ? [Number(m[1]), Math.max(Number(m[1]), Number(m[2]))] : null;
}

/** The part of a place between two positions of it, as a range of the element's text (none = undefined). */
function rangeOf(p: Place, from: number, to: number): NoteSpot['range'] {
  // Line breaks joined in a heading: the positions are not known any more – the whole element.
  if (p.len !== p.raw.length) return undefined;
  const s = Math.max(0, from);
  const e = Math.min(p.len, to);
  if (e <= s) return undefined;
  if (p.text === p.raw) return { start: s, end: e };
  // A parenthetical that got its brackets: moved as its revision marks.
  const r = parenRevs([[s, e, '']], p.raw, p.text)[0];
  return r && { start: r[0], end: r[1] };
}

/**
 * The ScriptNotes of a file (#601, D-212). Final Draft up to 12 and Fade In keep a note inside its paragraph;
 * Final Draft 13 keeps them after the script (`<ScriptNotes>`) with a `Range` in the text of the whole script;
 * a note whose text was deleted is in `<UnanchoredScriptNotes>`. The name and a type without a tag of ours go
 * to the start of the text, so nothing the writer wrote is lost; an empty note is left out and said.
 */
function readNotes(fd: XNode, content: XNode, places: readonly Place[], inside: ReadonlyMap<string, XNode[]>, stray: readonly XNode[]): { notes: ImportedNote[]; loss: FdxNoteLoss } {
  const loss: FdxNoteLoss = { over: 0, cut: 0, loose: 0, colored: 0, bare: 0, empty: 0 };
  const found: { note: ImportedNote; at: number }[] = [];
  const full = places.filter((p) => p.len > 0);
  /** The place of a range in the script: where its text is, else the paragraph it stands in. */
  const locate = (r: [number, number]): NoteSpot | null => {
    if (r[1] > r[0]) {
      const i = placeAt(full, r[0]);
      for (const p of [full[i], full[i + 1]]) if (p && r[0] < p.start + p.len && r[1] > p.start) return { p, range: rangeOf(p, r[0] - p.start, r[1] - p.start) };
    }
    const i = placeAt(places, r[0]);
    const p = places[i];
    if (p && r[0] <= p.start + p.len) return { p };
    return places[i + 1] ? { p: places[i + 1] } : null;
  };
  /** Inside a paragraph: always there; the range in the script's text, else in the paragraph's own. */
  const within = (p: Place, r: [number, number] | null): NoteSpot => {
    if (!r) return { p };
    return { p, range: rangeOf(p, r[0] - p.start, r[1] - p.start) ?? (r[1] <= p.len ? rangeOf(p, r[0], r[1]) : undefined) };
  };
  const add = (n: XNode, home?: Place) => {
    // Never shortened on their own: the whole text of the note is, and that is said.
    const name = cleanShortText(n.attrs.Name ?? '', FDX_NOTE_CHARS);
    const type = cleanShortText(n.attrs.Type ?? '', FDX_NOTE_CHARS);
    const { body: read, cut } = noteText(n);
    if (!read && !name) {
      if (type) loss.bare++;
      else loss.empty++;
      return;
    }
    if (found.length >= FDX_NOTES_MAX) {
      loss.over++;
      return;
    }
    const tag = type ? noteTag(type) : undefined;
    // The name once, when the text is it or has it as its first line.
    const body = read === name ? '' : name && read.startsWith(`${name}\n`) ? read.slice(name.length + 1) : read;
    const whole = [name, type && !tag ? `Typ: ${type}` : '', body].filter(Boolean).join('\n');
    const text = clipText(whole, FDX_NOTE_CHARS);
    if (cut || text.length < whole.length) loss.cut++;
    const r = noteRange(n);
    let spot = home ? within(home, r) : r && locate(r);
    if (!spot) {
      loss.loose++;
      spot = { p: places[0] };
    }
    if (noteColored(n.attrs.Color)) loss.colored++;
    // Final Draft 13 writes „undefined“ for a writer without a name.
    const author = [n.attrs.WriterName, n.attrs.Author].map((a) => cleanShortText(a ?? '', 100)).find((a) => a && a !== 'undefined');
    const created = noteTime(n.attrs.DateTime);
    found.push({ note: { blockId: spot.p.id, text, ...spot.range, ...(tag ? { tag } : {}), ...(author ? { author } : {}), ...(created ? { created } : {}) }, at: spot.p.start + (spot.range?.start ?? 0) });
  };
  for (const p of places) for (const n of inside.get(p.id) ?? []) add(n, p);
  for (const n of stray) add(n);
  // Everything outside the script: after it, on the title page, without a place.
  for (const c of fd.children) if (typeof c !== 'string' && c !== content) for (const n of notesIn(c)) add(n);
  found.sort((a, b) => a.at - b.at);
  return { notes: found.map((f) => f.note), loss };
}

const SYNOPSIS_MAX = 10_000;
const CONTACT_MAX = 2_000;
/**
 * Lines joined, cut first (never cleaning megabytes), cleaned (D-120), then clipped to `max` characters
 * as the user sees them (never half an emoji).
 */
function clipped(lines: string[], max: number): string {
  let s = '';
  for (const l of lines) {
    s += (s ? '\n' : '') + l;
    if (s.length > max * 4) break;
  }
  return clipGraphemes(stripInvisible(clipText(s, max * 4)).trim(), max).trim();
}

/** A scene number usable as a locked number ("12", "12A", "A1"). */
export const SCENE_NO = /^[0-9A-Z][0-9A-Z.-]{0,9}$/;

const CREDIT_WORDS = String.raw`written\s+by|screenplay\s+by|teleplay\s+by|story\s+by|by|scénář|napsal[a]?|autor`;
const CREDIT = new RegExp(`^(${CREDIT_WORDS})(?=[\\s:]|$)`, 'iu');
const BY = String.raw`(?:written|created|screenplay|teleplay|story)\s+(?:and|&)\s+(?:directed|created|written|produced|teleplay|screenplay|story)\s+by|(?:written|created|story)\s+by|(?:an?\s+)?(?:original\s+)?(?:screenplay|teleplay|script|play)\s+by`;
const NAPSAL = String.raw`napsal[/(]a\)?|napsal[ai]?\s+a\s+režíroval[ai]?|scénář\s+napsal[ai]?|napsal[ai]?`;
/** The kind of work: a credit only with a name under it in the same column. */
const KIND = String.raw`scénář(?:\s+a\s+režie)?|autorka|autoři|autor|screenplay|teleplay`;
/** A whole line that is only a credit ("Written by", "Scénář:") – no title then. */
const CREDIT_ONLY = new RegExp(`^(?:${BY}|by|${NAPSAL}|${KIND})\\s*:?$`, 'iu');
const KIND_ONLY = new RegExp(`^(?:${KIND})\\s*:?$`, 'iu');
/** A credit with the name on its line ("Written by Olga Malá"). */
const CREDIT_NAME = new RegExp(`^(${BY}|by|${NAPSAL})(?:\\s*:\\s*|\\s+)(\\S.*)$`, 'iu');
/** The words between two authors on a line of their own. */
const AND = /^(and|&|a)$/iu;
/** An address, a phone or a web page: neither a title nor an author. */
const CONTACT = /@|https?:|www\.|^\+?[\d\s()./-]{7,}$/iu;
/** „Eva Malá“, „JAN VAN DYK,“: words with capitals, at least two (a line under the author without a space, #697). */
const FULL_NAME = /^(?:(?:a|and|&) )?\p{Lu}[\p{L}.'’-]*(?: (?:\p{Lu}[\p{L}.'’-]*|van|von|der|de|da|di|del|du|dos|la|le|ml\.|st\.|a|and|&))+,?$/u;
/** A credit of one person („Napsal“, „Autorka“): the line under the name is no other author (#697). */
const ONE_AUTHOR = /^(?:(?:scénář\s+)?napsala?|autor(?:ka)?)(?=[\s:]|$)/iu;
/** A word that a company, a place, a version, another profession or the rights have, a name not (#697). */
const NO_PERSON = /(?<!\p{L})(?:studi\p{L}*|televiz\p{L}*|television|tv|films?|filmy|filmov\p{L}*|pictures|produc\p{L}*|produk\p{L}*|entertainment|media|company|group|agentur\p{L}*|agency|nakladatelství|divadl\p{L}*|theat(?:re|er)|fakult\p{L}*|škol[ay]|univer\p{L}*|akademi\p{L}*|academy|school|ulice|náměstí|třída|město|street|road|avenue|city|copyright|rights?|reserved|práva|by|^from|^the|script|screenplay|scénář|draft|versions?|verze|revi[sz]\p{L}*|based|adapted|napsal\p{L}*|autor\p{L}*|podle|námět\p{L}*|motivy|režie|režis\p{L}*|režír\p{L}*|direct\p{L}*|dramaturg\p{L}*|kamera|hudba|music|překlad|přeložil\p{L}*|translat\p{L}*|kontakt|contact|zastoup\p{L}*|represented|střih|zvuk|episode|epizoda|pilot|díl|registered|registrováno|wga|bros|inc|llc|ltd|gmbh)(?!\p{L})/iu;
/** Never a name: a number (a date, an address) or a word of a draft. */
const NO_NAME = /\d|\b(?:draft|version)\b|^(?:verze|revize)(?=\s|$)/iu;

/** A line under the title that is certainly no part of it („Based on the novel by …“, „Directed by …“). */
const NO_TITLE = /^(?:based\s+on|adapted\s+from|na\s+motivy|námět|podle\s+(?:románu|povídky|knihy|hry|novely|skutečn\p{L}*)|directed\s+by|produced\s+by|režie)(?=[\s:]|$)/iu;

/** "Written by Olga Malá" → credit and name; "By the Sea", "By Night" is no credit. */
function creditName(t: string): { credit: string; author: string } | null {
  const m = CREDIT_NAME.exec(t);
  if (!m || !/^\p{Lu}/u.test(m[2]) || /^(?:the|an?|my|your)\s/iu.test(m[2]) || NO_NAME.test(m[2])) return null;
  if (/^by$/iu.test(m[1]) && !/\s/.test(m[2])) return null;
  return { credit: m[1], author: m[2] };
}
const SOURCE = /^(based\s+on|adapted\s+from|from\s+the|podle|na\s+motivy|námět)(?=[\s:]|$)/iu;
const DATE = /^(\d{1,4}\s?[./-]\s?\d{1,2}\s?[./-]\s?\d{1,4}|(draft|verze|revize)(?=[\s:]).*\d)/iu;
const MONTH = String.raw`led(?:en|na)|únor[a]?|březen|března|dub(?:en|na)|květ(?:en|na)|červen(?:ec|ce)?|června|srp(?:en|na)|září|říj(?:en|na)|listopadu?|prosin(?:ec|ce)|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|jaro|léto|podzim|zima|spring|summer|fall|autumn|winter`;
/** A right-aligned line that is a date or a draft in words („prosinec 2026“, "May 5, 2026", "Final", „Druhá verze“). */
const DATE_WORDS = new RegExp(`^(?:(?:\\d{1,2}(?:\\.|st|nd|rd|th)?\\s*)?(?:${MONTH})\\.?,?\\s+(?:\\d{1,2}(?:st|nd|rd|th)?,?\\s+)?\\d{4}|(?:\\d{1,2}\\s?[./-]\\s?)?\\d{4}|final|finální|shooting\\s+script|(?:\\S+\\s+){0,2}(?:draft|version|revisions?|rev|verze|revize)[.,:]?(?:\\s.*\\d)?)$`, 'iu');
const rightDate = (t: string) => DATE.test(t.slice(0, 200)) || (t.length <= 60 && DATE_WORDS.test(t));

interface TitleLine {
  align: string;
  text: string;
  /** Its place among the lines with text. */
  i: number;
  /** Lines with no empty one between them have the same number. */
  block: number;
  gap?: boolean;
}

/** A line of a title page as the file has it. */
export interface TitleRow {
  align: string;
  text: string;
  /** A space above it (a page tells no empty lines). */
  gap?: boolean;
  /** The height of its letters, and how many times higher the way from the line above is. */
  size?: number;
  space?: number;
}

/** A line above the title: a company („Studio Alfa“, „Eva Malá uvádí“), the kind of work („Literární scénář“). What is under it is no subtitle. */
const ABOVE_TITLE = /(?<!\p{L})(?:(?:uvádí|uvádějí|představuj[eí]|presents?)(?:\s+(?:film|snímek))?\s*[:.…]*$|(?:studio|studia|televize|pictures|productions?|produkce|entertainment|films|ve\s+spolupráci|v\s+koprodukci|in\s+association\s+with|film\s+by|(?:literární|technický|filmový|televizní)\s+scénář|scénář\s+k|celovečerní\s+film)(?!\p{L}))/iu;
/** A title that goes on: a comma or a small word at the end of the line („Cesta do“, "The Lord of the"). */
const GOES_ON = /(?:,|(?:^|\s)(?:a|i|o|u|v|ve|k|ke|s|se|z|ze|do|na|od|po|pro|při|pod|nad|bez|an|the|of|and|to|in|on|for|with|from|by))$/u;
/** From here on a line of the title page has a space above it. */
const SPACED = 1.6;
/**
 * Whether the title ends before line `i` of a title page (PDF, Final Draft) and its subtitle begins (#690): smaller letters, or a
 * space between them that says so. Capitals printed apart are one title of two lines. `credit` = the first credit
 * under the title (-1 = none).
 */
function subtitleAt(head: readonly TitleRow[], i: number, credit: number): boolean {
  const centred = (l: TitleRow) => l.align === 'Center';
  const [a, b] = [head[i - 1], head[i]];
  if (!a?.size || !b.size || !centred(a) || !centred(b)) return false;
  // Larger letters: the title itself („Studio uvádí / MŮJ FILM“), also when only the line after it has them
  // (never a credit: it is no title, #707).
  const after = head[i + 1];
  if (b.size > a.size * 1.1 || (after?.size && i + 1 !== credit && centred(after) && after.size > b.size * 1.1 && after.size > a.size * 0.9)) return false;
  if (b.size <= a.size * 0.8) return true;
  const spaced = (l: TitleRow) => (l.space ?? 0) >= SPACED;
  const caps = (l: TitleRow) => /\p{L}/u.test(l.text) && l.text === l.text.toUpperCase();
  if (!spaced(b) || /^\p{Ll}/u.test(b.text) || (caps(b) && !caps(a))) return false;
  // An empty row (Final Draft) says nothing of the space between two lines.
  const line = (l: TitleRow | undefined) => !!l?.text && centred(l);
  const tight = (from: number, to: number) => head.slice(from, to).some((l, k) => !spaced(l) && line(l) && line(head[from + k - 1]));
  // Lines of the title right under each other, then a space; else other letters, or a page not spaced throughout.
  if (tight(0, i) || (caps(a) ? !caps(b) : tight(0, head.length))) return true;
  // Every line apart (Fade In, #707): under the title and above the credit, no nearer to the title than to the next line.
  if (caps(a) || i >= credit || !line(after) || (after.space ?? 0) > (b.space ?? 0) * 1.25) return false;
  const end = a.text.slice(-120);
  const over = head[i - 2]?.text.slice(-120) ?? '';
  if (ABOVE_TITLE.test(end) || GOES_ON.test(end)) return false;
  // What stands above the title goes on in its second line („A Film by / Jane Doe“, „Studio Alfa uvádí / film Jany Novákové“).
  if (ABOVE_TITLE.test(over) && (GOES_ON.test(over) || /^\p{Ll}/u.test(a.text))) return false;
  // Smaller letters only further below: the title ends there (its second line has the same ones).
  return !head.slice(i + 1, credit + 1).some((l) => l.size && l.size <= (b.size ?? 0) * 0.8);
}

/** A line of a title page that is a credit („Scénář“, „Written by Olga Malá“). */
export const isCredit = (t: string): boolean => t.length <= 120 && (CREDIT_ONLY.test(t) || !!creditName(t));

/** The rows with an empty one where the subtitle surely begins (an empty line tells it from the title, #627). */
export function withSubtitle(rows: readonly TitleRow[]): TitleRow[] {
  const credits = rows.map((r) => isCredit(r.text));
  // Never the first line: a title, or a heading „SCÉNÁŘ“ above it.
  const top = rows.findIndex((r) => !!r.text);
  const credit = credits.findIndex((c, i) => c && i > top);
  return rows.flatMap((r, i) => (subtitleAt(rows, i, credit) ? [{ align: 'Center', text: '' }, r] : [r]));
}

/** Lines of a title page read from a file (a page has some fifty). */
const TITLE_ROWS = 2_000;
/** The lines of a paragraph of the title page: the size of its letters, the space the file puts above it. */
function titleRows(p: XNode): TitleRow[] {
  const num = (v: string | undefined, or: number) => (Number(v) > 0 && Number(v) < 1000 ? Number(v) : or);
  const size = kids(p, 'Text').reduce((n, t) => Math.max(n, num(t.attrs.Size, 0)), 0) || 12;
  const space = 1 + num(p.attrs.SpaceBefore, 0) / size;
  return paraText(p)
    .split('\n', TITLE_ROWS)
    .map((t) => t.trim())
    .map((text, i) => ({ align: p.attrs.Alignment ?? '', text, ...(text ? { size, space: i ? 1 : space, gap: !i && space >= SPACED } : {}) }));
}

/** A longer title page is not looked at as our own export. */
const OWN_ROWS = 400;
const OWN_CHARS = 20_000;
/**
 * The title page of our own export (#627, D-223): the fields that give exactly these paragraphs when written
 * again (fdxTitleRows), so nothing is lost and nothing lands in another field. Null = another file. Where more
 * fields give the same page (a title and one line under it, no credit), the wording decides.
 */
function ownTitle(rows: { align: string; text: string }[]): TitleMeta | null {
  if (!rows.some((r) => r.text) || rows.length > OWN_ROWS || rows.reduce((n, r) => n + r.text.length, 0) > OWN_CHARS) return null;
  const end = (align: string, from: number) => rows.reduce((n, r, i) => (r.text && r.align === align ? Math.max(n, i + 1) : n), from);
  const c = end('Center', 0);
  const r = end('Right', c);
  const text = (from: number, to?: number) => rows.slice(from, to).map((x) => x.text).join('\n').trim();
  const middle = text(0, c);

  // The centred blocks: every choice of the five fields in their order, the credit where it reads as one.
  const blocks = middle ? middle.split(/\n{2,}/) : [];
  const tops: [score: number, fields: string[]][] = [];
  if (blocks.length <= 5) {
    const sourced = SOURCE.test(blocks[blocks.length - 1] ?? '');
    for (let mask = 0; mask < 32; mask++) {
      let k = 0;
      const f = [0, 1, 2, 3, 4].map((b) => (mask & (1 << b) ? (blocks[k++] ?? '') : ''));
      if (k === blocks.length) tops.push([(CREDIT_ONLY.test(f[2].slice(0, 200)) ? 16 : 0) + (f[0] ? 8 : 0) + (!!f[4] === sourced ? 4 : 0) + (f[3] ? 2 : 0), f]);
    }
    tops.sort((a, b) => b[0] - a[0]);
  }
  // A page too full for empty lines: by the credit line.
  if (blocks.length === 1) {
    const ls = middle.split('\n');
    const credit = (l: string) => l.length <= 120 && CREDIT_ONLY.test(l);
    const below = ls.findIndex((l, i) => i > 0 && credit(l)); // the first line may be a title that reads as a credit
    const at = below < 0 && credit(ls[0]) ? 0 : below;
    const head = ls.slice(0, at < 0 ? 1 : at);
    const under = ls.slice(at < 0 ? 1 : at + 1);
    const from = under.findIndex((l) => SOURCE.test(l));
    const source = from < 0 ? [] : under.splice(from);
    tops.unshift([0, [head[0] ?? '', head.slice(1).join('\n'), at < 0 ? '' : ls[at], under.join('\n'), source.join('\n')]]);
  }

  // The right block: the date is its last line, only when it reads as one – an empty line may be the contact's own.
  const right = text(c, r);
  const cut = right.lastIndexOf('\n');
  const last = right.slice(cut + 1);
  const dated = { contactR: right.slice(0, cut + 1).trim(), draftDate: last };
  const sides = [{ contactR: right, draftDate: '' }];
  if (rightDate(last)) sides.unshift(dated);

  for (const [, [title, subtitle, credit, author, src]] of tops)
    for (const { contactR, draftDate } of sides) {
      const m: TitleMeta = { title, subtitle, credit, author, source: src, draftDate, contact: text(r), contactR };
      const out = fdxTitleRows(m);
      if (out.length === rows.length && out.every((o, i) => o.text === rows[i].text && (!o.text || o.align === rows[i].align))) return m;
    }
  return null;
}

/**
 * A title page with a credit line ("by", "Napsal", #601, #604): the title is all above it, the author the line
 * below it (or the name on it), whatever their alignment. Not in the title: a date, a contact, a corner text
 * (right-aligned, or beside the edge above the first centered line). What stands under an empty line below the
 * title is the subtitle (#627). `used` = the lines taken. Null = no such
 * line, or none with an author (then the centered lines decide as before).
 */
function byCredit(ls: readonly TitleLine[]): { meta: Partial<TitleMeta>; used: Set<number> } | null {
  const center = (i: number) => !ls[i].align || ls[i].align === 'Center';
  // Short lines only (the patterns never run over a crafted long one).
  const short = ls.map((l) => (l.text.length <= 120 ? l.text : ''));
  const only = short.map((t) => CREDIT_ONLY.test(t));
  const named = short.map((t, i) => (only[i] ? null : creditName(t)));
  const aside = (t: string) => DATE.test(t.slice(0, 200)) || CONTACT.test(t.slice(0, 200));
  const author = (i: number, at: number) =>
    i < ls.length && !only[i] && !named[i] && !SOURCE.test(ls[i].text) && !aside(ls[i].text) && !NO_NAME.test(ls[i].text.slice(0, 200)) && !(KIND_ONLY.test(short[at]) && center(at) && !center(i));
  const first = ls.findIndex((l, i) => !only[i] && !named[i] && !aside(l.text));
  const at = [
    // The first credit under the title („SCÉNÁŘ / Dům / Napsal / Eva“).
    ls.findIndex((_, i) => first >= 0 && first < i && (named[i] ? true : only[i] && author(i + 1, i))),
    // A title that is a word of a credit („Autorka / Napsala / Eva“); no title at all.
    ls.findIndex((_, i) => i > 0 && only[i] && author(i + 1, i)),
    only[0] && author(1, 0) ? 0 : -1,
  ].find((i) => i >= 0);
  if (at === undefined) return null;
  const used = new Set([at]);
  let over: number[] = [];
  for (let i = 0; i < at; i++) if (!only[i] && !named[i] && !aside(ls[i].text)) over.push(i);
  // Never the first line: it is the title whatever it says.
  over = over.filter((i, k) => !k || !NO_TITLE.test(ls[i].text));
  if (over.length) {
    const top = over.find(center);
    if (top !== undefined) over = over.filter((i) => i >= top && ls[i].align !== 'Right');
    for (let i = 0; i < at; i++) if (only[i]) used.add(i); // a heading „SCÉNÁŘ“ above the title
  } else for (let i = 0; i < at; i++) if (only[i]) over.push(i);
  for (const i of over) used.add(i);
  let by = named[at]?.author ?? ls[at + 1].text;
  let next = at + 1;
  if (!named[at]) used.add(next++);
  const alone = (!!named[at] && !/^(?:scénář\s+)?napsali(?=[\s:])/iu.test(short[at])) || ONE_AUTHOR.test(short[at]);
  /** Another author on a line of their own (#697): right under the one before, in the same column, a whole name. */
  const another = (i: number) => {
    const [a, b] = [ls[i - 1], ls[i]];
    if (alone || !b || b.block !== a.block || b.gap || b.align !== a.align || short[i].length > 60) return false;
    const t = short[i].normalize('NFC').replace(/\s+/g, ' ');
    return !NO_PERSON.test(t) && FULL_NAME.test(t);
  };
  for (;;) {
    // „Eva / a / Petr“: both.
    if (AND.test(ls[next]?.text ?? '') && author(next + 1, at)) {
      by += ` ${ls[next].text} ${ls[next + 1].text}`;
      used.add(next).add(next + 1);
      next += 2;
    } else if (another(next)) {
      by += `\n${ls[next].text}`;
      used.add(next++);
    } else break;
  }
  const part = (sub: boolean) => over.filter((i) => (ls[i].block !== ls[over[0]].block) === sub).map((i) => ls[i].text).join(' ');
  const title = part(false);
  const subtitle = part(true);
  return { meta: { ...(title ? { title } : {}), ...(subtitle ? { subtitle } : {}), credit: named[at]?.credit ?? ls[at].text, author: by }, used };
}

/**
 * Title page paragraphs → title, credit, author, source, date, contact (heuristics, cleaned – D-120).
 * Our own export comes back as it was (ownTitle). Else a credit line decides the title and the author (byCredit);
 * else the alignment. Centered lines: the title, the credit ("Written by", "Scénář" …) and the author after it
 * (without a credit: the author), then the source. Other lines: what reads as a date is the draft date, the
 * right-aligned ones under the title are the right contact, the rest is the contact. Empty lines matter where the
 * caller has them.
 */
export function titleMeta(lines: readonly TitleRow[]): Partial<TitleMeta> {
  const rows = lines.map((l) => ({ align: l.align, text: l.text.trim(), gap: l.gap }));
  const own = ownTitle(rows);
  if (own) return { ...cleanTitle(own), ...(own.credit ? {} : { credit: '' }) }; // not the default „Scénář“
  const ls: TitleLine[] = [];
  let block = 0;
  for (const l of rows) {
    if (l.text) ls.push({ ...l, i: ls.length, block });
    else block++;
  }
  const credited = byCredit(ls);
  const rest = credited ? ls.filter((_, k) => !credited.used.has(k)) : ls;
  const centered = (l: { align: string; text: string }) => !l.align || l.align === 'Center';
  // Beside a known author a centered date is the draft's, not a source.
  const dated = (l: { text: string }) => !!credited && DATE.test(l.text);
  const center = rest.filter((l) => centered(l) && !dated(l)).map((l) => l.text);
  const other = rest.filter((l) => !centered(l) || dated(l));
  const meta: Partial<TitleMeta> = { ...credited?.meta };
  let i = 0;
  if (!credited) {
    if (center[i] && !CREDIT_ONLY.test(center[i].slice(0, 200))) meta.title = center[i++];
    if (center[i] && (CREDIT.test(center[i]) || CREDIT_ONLY.test(center[i].slice(0, 200)))) meta.credit = center[i++];
    if (center[i] && !SOURCE.test(center[i])) meta.author = center[i++];
  }
  const contact: string[] = [];
  const contactR: string[] = [];
  // A right-aligned text above the title is no contact block of the bottom.
  const top = ls.findIndex((l, k) => (credited ? credited.used.has(k) : centered(l)));
  if (center.length > i) meta.source = center.slice(i).join(' ');
  for (const l of other) {
    if (!meta.draftDate && (DATE.test(l.text) || (l.align === 'Right' && rightDate(l.text)))) meta.draftDate = l.text;
    else if (l.align === 'Right' && l.i > top) contactR.push(l.text);
    else contact.push(l.text);
  }
  if (contact.length) meta.contact = contact.join('\n');
  if (contactR.length) meta.contactR = contactR.join('\n');
  return cleanTitle(meta);
}

/** Fields that may have more lines. */
const LINES: ReadonlySet<string> = new Set(['subtitle', 'author', 'source', 'contact', 'contactR']);
function cleanTitle(meta: Partial<TitleMeta>): Partial<TitleMeta> {
  const out: Partial<TitleMeta> = {};
  for (const [k, v] of Object.entries(meta) as [keyof TitleMeta, string][]) {
    const clean = k === 'contact' || k === 'contactR' || (LINES.has(k) && v.includes('\n')) ? clipped([v], CONTACT_MAX) : cleanShortText(v, 300);
    if (clean) out[k] = clean;
  }
  return out;
}

/** Reads an FDX screenplay. Throws FdxError with a message for the user. */
export function parseFdx(src: string): ParsedFdx {
  const root = parseXml(src, { doctype: true });
  const fd = kid(root, 'FinalDraft');
  if (!fd) throw new FdxError('Soubor není scénář Final Draft (chybí FinalDraft).');
  const content = kid(fd, 'Content');
  if (!content) throw new FdxError('Soubor Final Draft neobsahuje scénář (chybí Content).');

  const blocks: Block[] = [];
  const numbers: Record<string, string> = {};
  const marks = new Map<string, [number, number, string][]>();
  const fmts = new Map<string, Span[]>();
  let unknown = 0;
  let scenes = 0;
  let numbered = 0;
  // Where each element is in the file's text and the ScriptNotes inside it (#601).
  const places: Place[] = [];
  const inside = new Map<string, XNode[]>();
  const stray: XNode[] = [];
  let pos = 0;
  const visit = (p: XNode) => {
    if (blocks.length >= FDX_LIMITS.paragraphs) throw new FdxError('Soubor má příliš mnoho odstavců.');
    // Dual dialogue (#350, D-170): its paragraphs one after another, the second cue marked (the right column).
    const dual = kid(p, 'DualDialogue');
    if (dual) {
      const first = blocks.length;
      pos++; // the paragraph holding both speeches counts too
      for (const q of kids(dual, 'Paragraph')) visit(q);
      // A note beside the speeches: at the first of them.
      const beside = [...notesIn(p, 'DualDialogue'), ...kids(dual, 'ScriptNote')];
      const at = blocks[first]?.id;
      if (at === undefined) for (const n of beside) stray.push(n);
      else if (beside.length) inside.set(at, [...beside, ...(inside.get(at) ?? [])]);
      const cue = blocks.slice(first).filter((b) => b.type === 'character')[1];
      if (cue) cue.dual = 1;
      return;
    }
    const typeName = p.attrs.Type ?? 'Action';
    let type = own(TYPE, typeName) ? TYPE[typeName] : undefined;
    if (!type) {
      type = 'action';
      unknown++;
    }
    const { text: raw, revs, fmt, len } = paraRuns(p, type === 'scene');
    // A centred line that names an act (Fade In writes no type for it, #697): as in a PDF (#623).
    if ((type === 'action' || type === 'general') && p.attrs.Alignment === 'Center') {
      const name = raw.length <= 200 ? raw.replace(/\s+/g, ' ').trim() : '';
      if (ACT_LINE.test(name) || ACT_WORD.test(name)) type = 'act';
    }
    // A parenthetical in brackets, as the editor keeps it (#297); revision marks shift with the opening one.
    const text = type === 'parenthetical' ? inParens(raw) : raw;
    const b: Block = { id: uid(), type, text };
    places.push({ id: b.id, start: pos, len, raw, text });
    pos += len + 1;
    const sn = notesIn(p);
    if (sn.length) inside.set(b.id, sn);
    if (revs.length) marks.set(b.id, text === raw ? revs : parenRevs(revs, raw, text));
    // The formatting (#353) moves the same way (a span's kind and colour in the place of the revision).
    if (fmt.length) {
      const moved = text === raw ? fmt : parenRevs(fmt.map((m) => [m.s, m.e, `${m.k}|${m.c ?? ''}`] as [number, number, string]), raw, text).map(([s, e, r]) => ({ s, e, k: r.split('|')[0], c: r.split('|')[1] || undefined }) as Span);
      if (moved.length) fmts.set(b.id, moved);
    }
    if (type === 'scene') {
      scenes++;
      // Locked numbers are capitals and digits ("12A", "A1" – scenes.ts adds letters after them).
      const no = (p.attrs.Number ?? '').trim().toUpperCase();
      if (no && SCENE_NO.test(no)) {
        numbers[b.id] = no;
        numbered++;
      }
      const sum = kid(kid(p, 'SceneProperties'), 'Summary');
      const summary = sum ? clipped(kids(sum, 'Paragraph').map(paraText), SYNOPSIS_MAX) : '';
      if (summary) b.synopsis = summary;
    }
    blocks.push(b);
  };
  for (const p of kids(content, 'Paragraph')) visit(p);
  // One by one: a hostile file may have more of them than a call takes.
  for (const n of kids(content, 'ScriptNote')) stray.push(n);
  // A file of notes only: an empty element to hold them.
  if (!blocks.length && notesIn(fd).length) visit({ name: 'Paragraph', attrs: {}, children: [] });
  const { notes, loss } = readNotes(fd, content, places, inside, stray);

  // Empty paragraphs at the end of the file are left out (#697); one that holds a note stays, and never none at all.
  const held = new Set(notes.map((n) => n.blockId));
  for (let b = blocks[blocks.length - 1]; blocks.length > 1 && (b.type === 'action' || b.type === 'general') && !b.text.trim() && !held.has(b.id); b = blocks[blocks.length - 1]) {
    blocks.pop();
    marks.delete(b.id);
    fmts.delete(b.id);
  }

  const { sceneLock, plain, note: numbersNote } = lockFromNumbers(blocks, numbers);

  const tp = kid(kid(fd, 'TitlePage'), 'Content');
  const meta = tp ? titleMeta(withSubtitle(kids(tp, 'Paragraph').slice(0, TITLE_ROWS).flatMap(titleRows).slice(0, TITLE_ROWS))) : {};
  const textMarks = fmts.size ? flatMarks(fmts, blocks) : undefined;
  const layout = fdxLayout(fd);
  return {
    meta,
    blocks,
    sceneLock,
    plainNumbers: plain,
    numbersNote,
    numbered,
    scenes,
    unknown,
    revisions: readRevisions(fd, marks),
    ...(textMarks ? { textMarks } : {}),
    ...(layout.format ? { format: layout.format } : {}),
    ...(layout.other ? { otherLayout: true } : {}),
    ...(notes.length ? { scriptNotes: notes } : {}),
    ...(Object.values(loss).some(Boolean) ? { noteLoss: loss } : {}),
  };
}

/** The element settings a format template is told by (the ones its templates differ in). */
const LAYOUT_TYPES: [string, ElementType][] = [
  ['Scene Heading', 'scene'],
  ['Action', 'action'],
  ['Character', 'character'],
  ['Parenthetical', 'parenthetical'],
  ['Dialogue', 'dialogue'],
];

/**
 * The format template of a file by its element settings (#356, D-178): a stored template only when every one
 * of LAYOUT_TYPES has exactly its indents and alignment (to 0.01") – what EZDraft writes for it. Settings
 * clearly unlike a film (a centred cue, a cue near the margin, dialogue 5" or wider) without such a match =
 * `other`; anything else (no settings, Final Draft's or EZDraft's film) = a film.
 */
export function fdxLayout(fd: XNode): { format?: StoredFormat; other: boolean } {
  const spec = new Map<string, { align: string; left: number; right: number }>();
  for (const es of kids(fd, 'ElementSettings')) {
    const ps = kid(es, 'ParagraphSpec');
    const name = es.attrs.Type ?? '';
    if (!ps || spec.has(name)) continue;
    spec.set(name, { align: ps.attrs.Alignment ?? 'Left', left: Number(ps.attrs.LeftIndent), right: Number(ps.attrs.RightIndent) });
  }
  if (!LAYOUT_TYPES.every(([n]) => spec.has(n))) return { other: false };
  const near = (a: number, b: number) => Number.isFinite(a) && Math.abs(a - b) < 0.006;
  const ALIGN = { left: 'Left', center: 'Center', right: 'Right' } as const;
  for (const id of STORED_FORMATS) {
    const hit = LAYOUT_TYPES.every(([n, t]) => {
      const e = elementStyle(t, id);
      const x = spec.get(n)!;
      return x.align === ALIGN[e.align] && near(x.left, 1.5 + e.indent) && near(x.right, 1.5 + e.indent + e.width);
    });
    if (hit) return { format: id, other: false };
  }
  const cue = spec.get('Character')!;
  const dlg = spec.get('Dialogue')!;
  const other = cue.align === 'Center' || (Number.isFinite(cue.left) && cue.left < 2.5) || (Number.isFinite(dlg.right - dlg.left) && dlg.right - dlg.left >= 5);
  return { other };
}

/**
 * Scene numbers read from an imported file (block id → number, only valid ones): production numbers are
 * locked (D-122), plain 1, 2, … N in order come out the same unlocked. A scene without a number, or with one
 * another scene has already, gets a number after the scene before it (12A, `sceneLabels`) – the numbers of the
 * file stay (D-212) and `note` says how many are missing.
 */
export function lockFromNumbers(blocks: Block[], numbers: Record<string, string>): { sceneLock: SceneLock | null; plain: boolean; note: string | null } {
  const scenes = blocks.filter((b) => b.type === 'scene');
  const kept: Record<string, string> = {};
  const seen = new Set<string>();
  let repeated = 0;
  for (const b of scenes) {
    if (!own(numbers, b.id)) continue;
    if (seen.has(numbers[b.id])) repeated++;
    else {
      seen.add(numbers[b.id]);
      kept[b.id] = numbers[b.id];
    }
  }
  if (!seen.size) return { sceneLock: null, plain: false, note: null };
  // Plain 1, 2, … N in order is what any program numbers automatically: used as is (the same numbers
  // come out unlocked). Only production numbers are frozen: letters (12A, A1, 12.1), gaps or another order.
  const plain = !repeated && scenes.every((b, i) => !own(kept, b.id) || kept[b.id] === String(i + 1));
  const missing = scenes.length - seen.size;
  const note = missing
    ? `Číslo v souboru ${pluralForm(missing, 'nemá', 'nemají', 'nemá')} ${missing} z ${scenes.length} scén${repeated ? ` (z toho ${repeated} ${pluralForm(repeated, 'má', 'mají', 'má')} číslo, které už má jiná scéna)` : ''} – ${plain ? 'scény se číslují 1, 2, 3 …' : 'čísla ze souboru zůstala, chybějící se doplnila podle předchozí scény (např. 12A).'}`
    : null;
  return { sceneLock: plain ? null : { locked: true, numbers: kept }, plain, note };
}

/** What the import should tell the user (null = nothing). */
export function importNote(p: ParsedFdx): string | null {
  const parts: string[] = [];
  if (p.numbersNote) parts.push(p.numbersNote);
  if (p.format) parts.push(`Úprava ze souboru: šablona formátu ${formatSpec(p.format).name} (změníte ji v Soubor › Stránky › Šablona formátu).`);
  else if (p.otherLayout) parts.push('Úprava prvků v souboru neodpovídá filmu (např. divadelní hra) – šablonu formátu zvolíte v Soubor › Stránky › Šablona formátu.');
  if (p.unknown > 0) parts.push(p.unknown === 1 ? '1 odstavec neznámého typu je ve scénáři jako akce.' : `${p.unknown} ${p.unknown < 5 ? 'odstavce' : 'odstavců'} neznámého typu ${p.unknown < 5 ? 'jsou' : 'je'} ve scénáři jako akce.`);
  const l = p.noteLoss;
  const sn = (n: number) => `${n} ${pluralForm(n, 'poznámka', 'poznámky', 'poznámek')} ScriptNotes`;
  if (l?.loose) parts.push(`${sn(l.loose)} v souboru ${pluralForm(l.loose, 'nemá', 'nemají', 'nemá')} místo ve scénáři – ${pluralForm(l.loose, 'je', 'jsou', 'je')} u prvního prvku.`);
  if (l?.colored) parts.push(`${sn(l.colored)} ${pluralForm(l.colored, 'má', 'mají', 'má')} v souboru vlastní barvu – ta se nepřenáší, barvu určuje štítek.`);
  if (l?.bare) parts.push(`${sn(l.bare)} bez textu i názvu (jen typ) ${pluralForm(l.bare, 'je vynechaná', 'jsou vynechané', 'je vynechaných')}.`);
  if (l?.empty) parts.push(`${l.empty} ${pluralForm(l.empty, 'prázdná poznámka', 'prázdné poznámky', 'prázdných poznámek')} ScriptNotes ${pluralForm(l.empty, 'je vynechaná', 'jsou vynechané', 'je vynechaných')}.`);
  if (l?.cut) parts.push(`${sn(l.cut)} ${pluralForm(l.cut, 'je zkrácená', 'jsou zkrácené', 'je zkrácených')} na 10 000 znaků.`);
  if (l?.over) parts.push(`${sn(l.over)} nad 5 000 z jednoho souboru ${pluralForm(l.over, 'je vynechaná', 'jsou vynechané', 'je vynechaných')}.`);
  return parts.length ? parts.join('\n') : null;
}

// ------------------------------------------------------------------ export

const FDX_TYPE: Record<ElementType, string> = {
  scene: 'Scene Heading',
  action: 'Action',
  character: 'Character',
  parenthetical: 'Parenthetical',
  dialogue: 'Dialogue',
  transition: 'Transition',
  shot: 'Shot',
  general: 'General',
  act: 'New Act',
  // Never written (#341, D-165): Final Draft has no paragraph for a working note.
  note: 'Action',
  // An image paragraph (#359, D-177): its caption as a General line „[Obrázek: …]“ – the picture is left out.
  image: 'General',
};

/** What an export to FDX leaves out (#341, D-165, Q2 a): the working notes – a sentence to say so, or null. */
export function fdxLeftOut(blocks: readonly Block[], marks?: readonly TextMark[]): string | null {
  const n = blocks.filter((b) => b.type === 'note' && b.text.trim()).length;
  // Pictures of image paragraphs (#359, D-177): a line „[Obrázek: …]“ marks where each was.
  const k = blocks.filter((b) => b.type === 'image').length;
  // The verb by the count (#508): 1 „se nepřenáší“, 2–4 „se nepřenášejí“, 5+ „se nepřenáší“.
  const verb = (x: number) => pluralForm(x, 'nepřenáší', 'nepřenášejí', 'nepřenáší');
  const stay = (x: number) => (x === 1 ? 'zůstává' : 'zůstávají');
  const notes = n
    ? `${n === 1 ? 'Pracovní poznámka' : `${n} ${pluralForm(n, '', 'pracovní poznámky', 'pracovních poznámek')}`} se do FDX ${verb(n)} (Final Draft ${n === 1 ? 'ji' : 'je'} nezná) – ${stay(n)} v projektu a v exportu Fountain.`
    : '';
  const pics = k
    ? `${k === 1 ? 'Obrázek' : `${k} ${pluralForm(k, '', 'obrázky', 'obrázků')}`} ve scénáři se do FDX ${verb(k)} – na ${k === 1 ? 'jeho' : 'jejich'} místě je řádek „[${FDX_IMAGE}: popisek]“; ${k === 1 ? 'obrázek zůstává' : 'obrázky zůstávají'} v projektu a v PDF.`
    : '';
  // Footnotes (#359, D-177): Final Draft's files have none – their marks are left out, the text stays.
  const printed = new Set(blocks.filter((b) => b.type !== 'note').map((b) => b.id));
  const f = (marks ?? []).filter((m) => m.kind === 'footnote' && printed.has(m.blockId)).length;
  const fns = f
    ? `${f === 1 ? 'Poznámka pod čarou' : `${f} ${pluralForm(f, '', 'poznámky pod čarou', 'poznámek pod čarou')}`} se do FDX ${verb(f)} (soubor Final Draftu ${f === 1 ? 'ji' : 'je'} nezná) – ${stay(f)} v projektu, v PDF a v exportu Fountain.`
    : '';
  return [notes, pics, fns].filter(Boolean).join(' ') || null;
}

/** The word of the line an image paragraph leaves in FDX (#359, D-177). */
export const FDX_IMAGE = 'Obrázek';

/** Text safe inside XML: no characters XML forbids, markup escaped. */
export function xmlText(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (!validChar(c)) continue;
    out += ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : ch;
  }
  return out;
}

/** The font Final Draft writes its scripts in (#335, D-162). */
export const FDX_FONT = 'Courier Final Draft';
/** The standard tab stops of the header, footer and title page: centre 4.25", right 7.25" (#335). */
export const FDX_TABS = '<Tabstops><Tabstop Position="4.25" Type="Center"/><Tabstop Position="7.25" Type="Right"/></Tabstops>';

const inch = (n: number) => n.toFixed(2);
const fontSpec = (style: string) => `<FontSpec AdornmentStyle="0" Background="#FFFFFFFFFFFF" Color="#000000000000" Font="${FDX_FONT}" RevisionID="0" Size="12" Style="${style}"/>`;

/**
 * Element settings (#335): Courier Final Draft 12 pt, the indents from the left edge of the page as the
 * editor lays the elements out (1.5" margin + GEOMETRY, paginate.ts), the blank lines before an element as
 * points (12 pt = one line), capitals (and the act's underline) where the editor shows them; a new act
 * starts a page, the end of an act does not (#297).
 */
function elementSettings(format?: StoredFormat): string[] {
  type Row = [name: string, t: ElementType, style: string, align: 'Left' | 'Right' | 'Center', next: string, newPage?: boolean];
  const rows: Row[] = [
    ['General', 'general', '', 'Left', 'General'],
    ['Scene Heading', 'scene', 'AllCaps', 'Left', 'Action'],
    ['Action', 'action', '', 'Left', 'Action'],
    ['Character', 'character', 'AllCaps', 'Left', 'Dialogue'],
    ['Parenthetical', 'parenthetical', '', 'Left', 'Dialogue'],
    ['Dialogue', 'dialogue', '', 'Left', 'Action'],
    ['Transition', 'transition', 'AllCaps', 'Right', 'Scene Heading'],
    ['Shot', 'shot', 'AllCaps', 'Left', 'Action'],
    ['New Act', 'act', 'Underline+AllCaps', 'Center', 'Scene Heading', true],
    ['End of Act', 'act', 'Underline+AllCaps', 'Center', 'New Act'],
  ];
  // A format template (#356, D-178): its indents, blank lines, alignment and style; a film as above.
  const styleOf = (t: ElementType): string => {
    const e = elementStyle(t, format);
    return [e.bold && 'Bold', e.italic && 'Italic', e.underline && 'Underline', e.caps && 'AllCaps'].filter(Boolean).join('+');
  };
  const alignOf = (t: ElementType): Row[3] => ({ left: 'Left', center: 'Center', right: 'Right' } as const)[elementStyle(t, format).align];
  return rows.map(([name, t, filmStyle, filmAlign, next, newPage]) => {
    const g = format ? elementStyle(t, format) : GEOMETRY[t];
    const style = format ? styleOf(t) : filmStyle;
    const align = format ? alignOf(t) : filmAlign;
    // „General“ has none, as in Final Draft's own files: Fade In lays the title page out by it. In the script the
    // space is on the paragraph (generalSpec, #697).
    const space = name === 'General' ? 0 : format ? elementStyle(t, format).space : SPACE_BEFORE[t];
    return (
      `  <ElementSettings Type="${name}">${fontSpec(style)}` +
      `<ParagraphSpec Alignment="${align}" FirstIndent="${t === 'parenthetical' ? '-0.10' : '0.00'}" Leading="Regular" LeftIndent="${inch(1.5 + g.indent)}" RightIndent="${inch(1.5 + g.indent + g.width)}" SpaceBefore="${space * 12}" Spacing="1" StartsNewPage="${newPage ? 'Yes' : 'No'}"/>` +
      `<Behavior PaginateAs="${name}" ReturnKey="${next}" Shortcut=""/></ElementSettings>`
    );
  });
}

/** A general line of the script (#697): the blank lines before it, written on the paragraph the way Final Draft does. */
function generalSpec(format?: StoredFormat): string {
  const g = format ? elementStyle('general', format) : { ...GEOMETRY.general, space: SPACE_BEFORE.general, align: 'left' as const };
  const align = { left: 'Left', center: 'Center', right: 'Right' }[g.align];
  return ` Alignment="${align}" FirstIndent="0.00" Leading="Regular" LeftIndent="${inch(1.5 + g.indent)}" RightIndent="${inch(1.5 + g.indent + g.width)}" SpaceBefore="${g.space * 12}" Spacing="1" StartsNewPage="No"`;
}

/** The title page's lines (#622): the text column, single spaced. */
const FDX_TITLE_SPEC = 'FirstIndent="0.00" Leading="Regular" LeftIndent="1.50" RightIndent="7.50" SpaceBefore="0" Spacing="1" StartsNewPage="No"';

/** No header or footer of the project's own: the page number at the right tab stop (from page 2 on, as printed), an empty footer. */
const HEADER_FOOTER = [
  '  <HeaderAndFooter FooterFirstPage="Yes" FooterVisible="No" HeaderFirstPage="No" HeaderVisible="Yes" StartingPage="1">',
  `    <Header><Paragraph Alignment="Left" FirstIndent="0.00" Leading="Regular" LeftIndent="1.50" RightIndent="7.50" SpaceBefore="0" Spacing="1" StartsNewPage="No">${FDX_TABS}<Text Font="${FDX_FONT}" Size="12">		</Text><DynamicLabel Type="Page #"/><Text Font="${FDX_FONT}" Size="12">.</Text></Paragraph></Header>`,
  `    <Footer><Paragraph Alignment="Left" FirstIndent="0.00" Leading="Regular" LeftIndent="1.50" RightIndent="7.50" SpaceBefore="0" Spacing="1" StartsNewPage="No">${FDX_TABS}<Text Font="${FDX_FONT}" Size="12"></Text></Paragraph></Footer>`,
  '  </HeaderAndFooter>',
];

/** What the header and footer of an export are filled in with (#697). */
export interface FdxPages {
  /** The project's title page fields (also where the title page itself is not exported). */
  meta: TitleMeta;
  /** Pages of the script: Final Draft cannot count them, the number is written as it is now. */
  pages?: number;
}

/** The parts of the page Final Draft fills in by itself. */
const HF_LABEL: Record<string, string> = { pg: 'Page #', date: 'Date' };

/** The project's own header and footer (#344) in Final Draft's form: left, centre and right told by tabs. */
function headerFooterXml(p: FdxPages, rev: string): string[] {
  // One line of a page: nothing endless (a shared project may hold any text).
  const short = (t: string) => clipText(t, 300);
  const values = { pg: 0, pages: p.pages ?? 0, title: short(p.meta.title), rev: short(rev), draft: short(p.meta.draftDate), date: '' };
  const slot = (f: EditField): string => {
    const parts = clipText(metaField(p.meta, f), 1000)
      .split(/(\{\{\s*(?:pg|date)\s*\}\})/i)
      .map((x, i) => (i % 2 ? { label: HF_LABEL[x.slice(2, -2).trim().toLowerCase()] } : { text: expandTemplate(x, values).replace(/\s+/g, ' ') }));
    const first = parts[0];
    const last = parts[parts.length - 1];
    if (first.text !== undefined) first.text = first.text.trimStart();
    if (last.text !== undefined) last.text = last.text.trimEnd();
    return parts.map((x) => (x.label ? `<DynamicLabel Type="${x.label}"/>` : x.text ? run(x.text) : '')).join('');
  };
  const run = (t: string) => `<Text Font="${FDX_FONT}" Size="12">${xmlText(t)}</Text>`;
  const part = (fields: EditField[]) => {
    const [l, c, r] = fields.map(slot);
    return `${l}${c || r ? run('\t') : ''}${c}${r ? run('\t') : ''}${r}`;
  };
  const [head, foot] = [part(['hdrL', 'hdrC', 'hdrR']), part(['ftrL', 'ftrC', 'ftrR'])];
  const yes = (v: unknown) => (v ? 'Yes' : 'No');
  const first = yes(metaField(p.meta, 'hfFirst') === '1');
  const para = (x: string) => `<Paragraph Alignment="Left" ${FDX_TITLE_SPEC}>${FDX_TABS}${x || run('')}</Paragraph>`;
  return [
    `  <HeaderAndFooter FooterFirstPage="${first}" FooterVisible="${yes(foot)}" HeaderFirstPage="${first}" HeaderVisible="${yes(head)}" StartingPage="1">`,
    `    <Header>${para(head)}</Header>`,
    `    <Footer>${para(foot)}</Footer>`,
    '  </HeaderAndFooter>',
  ];
}

/** What Final Draft cannot do with the project's header and footer, for the export dialog; '' = nothing (#697). */
export function fdxHeaderNote(m: TitleMeta): string {
  return HF_FIELDS.some((f) => /\{\{\s*pages\s*\}\}/i.test(metaField(m, f))) ? 'Počet stran v záhlaví a zápatí se do .fdx zapíše jako pevné číslo podle EZDraftu, Final Draft ho sám nepočítá.' : '';
}

/**
 * A paragraph's revised parts (#345, D-169): [start, end, set number] of the revisions in `revIds`, cut to the
 * text (a capitalised cue longer or shorter), in order, not overlapping.
 */
function revisionCuts(text: string, br?: BlockRevision, revIds?: ReadonlyMap<string, number>): [number, number, number][] {
  const marks = (br?.m ?? []).filter(([, , r]) => revIds?.has(r)).map(([s, e, r]): [number, number, number] => [Math.min(s, text.length), Math.min(e, text.length), revIds!.get(r)!]);
  marks.sort((a, b) => a[0] - b[0]);
  const out: [number, number, number][] = [];
  let at = 0;
  for (const [s, e, id] of marks) {
    // An emoji revised by half (an older mark, a cue in capitals of another length) is revised whole (#614).
    const from = Math.max(inPair(text, s) ? s - 1 : s, at);
    const to = inPair(text, e) ? e + 1 : e;
    if (to <= from) continue;
    out.push([from, to, id]);
    at = to;
  }
  return out;
}

/**
 * A paragraph; `spans` = its formatting (#353): a `<Text>` run per piece of one format; `rev` = its revised parts
 * (#345): such a piece split further, a revised part in a run of its revision set (`RevisionID`).
 */
const para = (type: string, text: string, extra = '', inner = '', spans?: readonly Span[], rev: readonly [number, number, number][] = []) => {
  const runs = spans?.length ? wholeRuns(text, spans) : [{ t: text, f: {} }];
  const parts: string[] = [];
  let at = 0;
  for (const r of runs) {
    const end = at + r.t.length;
    let from = at;
    for (const [s, e, id] of rev) {
      const a = Math.max(s, from);
      const b = Math.min(e, end);
      if (b <= a) continue;
      if (a > from) parts.push(`<Text${fdxRunAttrs(r.f)}>${xmlText(text.slice(from, a))}</Text>`);
      parts.push(`<Text${fdxRunAttrs(r.f)} RevisionID="${id}">${xmlText(text.slice(a, b))}</Text>`);
      from = b;
    }
    if (from < end) parts.push(`<Text${fdxRunAttrs(r.f)}>${xmlText(text.slice(from, end))}</Text>`);
    at = end;
  }
  return `    <Paragraph Type="${type}"${extra}>${inner}${parts.join('') || '<Text></Text>'}</Paragraph>`;
};

/** A colour „#rrggbb“ as Final Draft writes it: 16 bits a channel („#RRRRGGGGBBBB“). */
export const fdxColor = (hex: string): string => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toUpperCase() : '#FFFFFFFFFFFF';
};

/**
 * The revision sets of a project (#345, D-169): each revision as a <Revision> with its name and colour in the
 * project's order (the names as the writer sees them, Czech or their own), the current one the active set;
 * the numbers the text runs refer to. None = no revisions.
 */
function revisionSets(rs?: RevisionState): { xml: string[]; ids: Map<string, number> } {
  const ids = new Map<string, number>();
  if (!rs?.list.length) return { xml: [], ids };
  rs.list.forEach((r, i) => ids.set(r.id, i + 1));
  const active = ids.get(rs.current ?? '') ?? rs.list.length;
  const xml = [
    `  <Revisions ActiveSet="${active}" Location="7.75" RevisionMode="No" RevisionsShown="Active" ShowAllMarks="No" ShowAllSets="No" ShowPageColor="No">`,
    ...rs.list.map((r, i) => `    <Revision Color="${fdxColor(revisionColorOf(rs, r.id).mark)}" FullRevision="No" ID="${i + 1}" Mark="*" Name="${xmlText(revisionLook(rs, r).name)}" Style=""/>`),
    '  </Revisions>',
  ];
  return { xml, ids };
}

/**
 * The screenplay as Final Draft XML. Locked scene numbers go out as `Number`; `marks` = the formatting by element
 * (#353); the revisions (#345) as revision sets with the revised text in their runs.
 */
/** `format`: the project's format template (#356, D-178) for the element settings; none = a film. `page`: for the header and footer (#697). */
export function toFdx(meta: TitleMeta, blocks: Block[], lock?: SceneLock, marks?: ReadonlyMap<string, readonly Span[]>, revisions?: RevisionState, format?: StoredFormat, page: FdxPages = { meta }): string {
  const sets = revisionSets(revisions);
  const general = generalSpec(format);
  const rev = (b: Block, text: string) => (sets.ids.size ? revisionCuts(text, revisions!.marks[b.id], sets.ids) : []);
  const labels = lock?.locked ? sceneLabels(blocks, lockScenes(blocks, lock)) : null;
  // An omitted scene (#355, D-173 Q2 a) always has its number („12 OMITTED 12“), also unlocked.
  const plain = labels ? null : sceneLabels(blocks);
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8" standalone="no" ?>', '<FinalDraft DocumentType="Script" Template="No" Version="5">', '  <Content>'];
  // Dual dialogues (#350, D-170): both speeches in one <DualDialogue>, as Final Draft writes them.
  const pairs = new Map(dualPairs(blocks).map((d) => [d.start, d.end]));
  let dualEnd = -1;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (i === dualEnd) {
      out.push('    </DualDialogue></Paragraph>');
      dualEnd = -1;
    }
    const end = pairs.get(i);
    if (end !== undefined) {
      out.push('    <Paragraph><DualDialogue>');
      dualEnd = end;
    }
    // A working note is no part of the script (#341, D-165): left out (fdxLeftOut says so).
    if (b.type === 'note') continue;
    if (b.type === 'image') {
      const cap = b.text.replace(/\s+/g, ' ').trim();
      out.push(para(FDX_TYPE.image, `[${FDX_IMAGE}${cap ? `: ${cap}` : ''}]`, general));
      continue;
    }
    // The formatting only where the text keeps its length (capitals of a few letters are longer – „ß“).
    const fm = (t: string) => (t.length === b.text.length ? marks?.get(b.id) : undefined);
    if (b.type === 'scene') {
      const no = labels?.get(b.id) ?? (isOmittedHeading(b) ? plain?.get(b.id) : undefined);
      const summary = b.synopsis?.trim() ? `<SceneProperties><Summary><Paragraph><Text>${xmlText(b.synopsis.trim())}</Text></Paragraph></Summary></SceneProperties>` : '';
      const up = b.text.toUpperCase();
      out.push(para(FDX_TYPE.scene, up, no ? ` Number="${xmlText(no)}"` : '', summary, fm(up), rev(b, up)));
    } else {
      // Cues, transitions, shots and act breaks in capitals, as the editor shows them (other programs may not set AllCaps).
      const text = b.type === 'character' || b.type === 'transition' || b.type === 'shot' || b.type === 'act' ? b.text.toUpperCase() : b.text;
      // The end of an act back as Final Draft's „End of Act“ (no new page there either, #297 G4).
      out.push(para(b.type === 'act' && ACT_END_RE.test(b.text) ? 'End of Act' : FDX_TYPE[b.type] ?? 'Action', text, b.type === 'general' ? general : '', '', fm(text), rev(b, text)));
    }
  }
  if (dualEnd >= 0) out.push('    </DualDialogue></Paragraph>');
  out.push('  </Content>', ...sets.xml);
  const tp = [meta.title, meta.subtitle, meta.credit, meta.author, meta.source, meta.contactR, meta.draftDate, meta.contact];
  // A title page only with something more than the credit (every project has „Scénář“ by default).
  if (tp.some((v) => v?.trim() && v !== meta.credit)) {
    out.push('  <TitlePage>', '    <Content>');
    for (const r of fdxTitleRows(meta)) out.push(`      <Paragraph Alignment="${r.align}" ${FDX_TITLE_SPEC} Type="General">${FDX_TABS}<Text>${xmlText(r.text)}</Text></Paragraph>`);
    out.push('    </Content>', '  </TitlePage>');
  }
  const cur = revisions?.list.find((r) => r.id === revisions.current);
  out.push(...(hasHeaderFooter(page.meta) ? headerFooterXml(page, cur ? revisionLook(revisions!, cur).name : '') : HEADER_FOOTER), ...elementSettings(format));
  out.push('</FinalDraft>');
  return out.join('\n') + '\n';
}
