/**
 * Final Draft XML (.fdx) import and export (#177, D-122).
 *
 * The file is untrusted input: a small XML reader of our own (no DOMParser, no network or file access)
 * that refuses any DOCTYPE / ENTITY declaration (no DTD, no external or custom entities), knows only the
 * five predefined entities and character references to valid XML characters, skips comments, processing
 * instructions and CDATA markers (CDATA text is kept), and stops at the limits below. Only the screenplay
 * is taken: paragraphs by type, the title page, scene summaries and scene numbers.
 */
import { isOmittedHeading, lockScenes, sceneLabels } from './scenes';
import { ACT_END_RE, GEOMETRY, SPACE_BEFORE } from './paginate';
import { elementStyle, formatSpec } from './scriptformats';
import { dualPairs } from './dual';
import { flatMarks, fromRuns, wholeRuns, type Run, type Span, type TextMark } from './textmarks';
import { fdxFormat, fdxRunAttrs } from './markcodec';
import { clipGraphemes, clipText, cleanShortText, stripInvisible } from './shorttext';
import { inPair } from './textdiff';
import { REVISION_COLORS, uid, type Block, type BlockRevision, type ElementType, type Revision, type RevisionState, type SceneLock, STORED_FORMATS, type StoredFormat, type TitleMeta } from './types';
import { colorName, revisionColorOf, revisionLook } from './revpalette';
import { pluralForm } from './plural';

/** Limits of an imported file. */
export const FDX_LIMITS = { chars: 20 * 1024 * 1024, depth: 64, paragraphs: 200_000, paragraphChars: 200_000, nodes: 1_000_000 };

export class FdxError extends Error {}

/** Revision sets imported from one file (#301). */
export const FDX_REVISIONS_MAX = 100;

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

/** Parses XML into a tree; throws FdxError on anything unsafe, malformed or over the limits. */
export function parseXml(src: string): XNode {
  if (src.length > FDX_LIMITS.chars) throw new FdxError('Soubor je příliš velký (víc než 20 MB).');
  if (/<!DOCTYPE|<!ENTITY/i.test(src)) throw new FdxError('Soubor obsahuje deklaraci DTD nebo entit – takový soubor z bezpečnostních důvodů neotevřu.');
  const root: XNode = { name: '#root', attrs: {}, children: [] };
  const stack: XNode[] = [root];
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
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
    if (src.startsWith('<!--', lt)) {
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
function paraRuns(p: XNode, oneLine = false): { text: string; revs: [number, number, string][]; fmt: Span[] } {
  let raw = 0;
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
  return { text, revs, fmt: fromRuns(fmt) };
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
/** A whole line that is only a credit ("Written by", "Scénář:") – no title then. */
const CREDIT_ONLY = new RegExp(`^(${CREDIT_WORDS})\\s*:?$`, 'iu');
const SOURCE = /^(based\s+on|adapted\s+from|from\s+the|podle|na\s+motivy|námět)(?=[\s:]|$)/iu;
const DATE = /^(\d{1,4}\s?[./-]\s?\d{1,2}\s?[./-]\s?\d{1,4}|(draft|verze|revize)(?=[\s:]).*\d)/iu;

/**
 * Title page paragraphs → title, credit, author, source, date, contact (heuristics, cleaned – D-120).
 * Centered lines: the title, the credit ("Written by", "Scénář" …) and the author after it (without a
 * credit: the author), then the source. Other lines: a date (or the first right-aligned line) is the
 * draft date, the rest is the contact.
 */
export function titleMeta(lines: { align: string; text: string }[]): Partial<TitleMeta> {
  const ls = lines.map((l) => ({ align: l.align, text: l.text.trim() })).filter((l) => l.text);
  const center = ls.filter((l) => !l.align || l.align === 'Center').map((l) => l.text);
  const other = ls.filter((l) => l.align && l.align !== 'Center');
  const meta: Partial<TitleMeta> = {};
  let i = 0;
  if (center[i] && !CREDIT_ONLY.test(center[i])) meta.title = center[i++];
  if (center[i] && CREDIT.test(center[i])) meta.credit = center[i++];
  if (center[i] && !SOURCE.test(center[i])) meta.author = center[i++];
  const contact: string[] = [];
  if (center.length > i) meta.source = center.slice(i).join(' ');
  for (const l of other) {
    if (!meta.draftDate && (DATE.test(l.text) || l.align === 'Right')) meta.draftDate = l.text;
    else contact.push(l.text);
  }
  if (contact.length) meta.contact = contact.join('\n');
  const out: Partial<TitleMeta> = {};
  for (const [k, v] of Object.entries(meta) as [keyof TitleMeta, string][]) {
    const clean = k === 'contact' ? clipped([v], CONTACT_MAX) : cleanShortText(v, 300);
    if (clean) out[k] = clean;
  }
  return out;
}

/** Reads an FDX screenplay. Throws FdxError with a message for the user. */
export function parseFdx(src: string): ParsedFdx {
  const root = parseXml(src);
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
  const visit = (p: XNode) => {
    if (blocks.length >= FDX_LIMITS.paragraphs) throw new FdxError('Soubor má příliš mnoho odstavců.');
    // Dual dialogue (#350, D-170): its paragraphs one after another, the second cue marked (the right column).
    const dual = kid(p, 'DualDialogue');
    if (dual) {
      const first = blocks.length;
      for (const q of kids(dual, 'Paragraph')) visit(q);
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
    const { text: raw, revs, fmt } = paraRuns(p, type === 'scene');
    // A parenthetical in brackets, as the editor keeps it (#297); revision marks shift with the opening one.
    const text = type === 'parenthetical' ? inParens(raw) : raw;
    const b: Block = { id: uid(), type, text };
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

  const { sceneLock, plain } = lockFromNumbers(blocks, numbers);

  const tp = kid(kid(fd, 'TitlePage'), 'Content');
  const meta = tp ? titleMeta(kids(tp, 'Paragraph').flatMap((q) => paraText(q).split('\n').map((text) => ({ align: q.attrs.Alignment ?? '', text })))) : {};
  const textMarks = fmts.size ? flatMarks(fmts, blocks) : undefined;
  const layout = fdxLayout(fd);
  return {
    meta,
    blocks,
    sceneLock,
    plainNumbers: plain,
    numbered,
    scenes,
    unknown,
    revisions: readRevisions(fd, marks),
    ...(textMarks ? { textMarks } : {}),
    ...(layout.format ? { format: layout.format } : {}),
    ...(layout.other ? { otherLayout: true } : {}),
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
 * Scene numbers read from an imported file (block id → number, only valid ones): locked only when every
 * scene has a unique production number (D-122) – plain 1, 2, … N in order comes out the same unlocked.
 */
export function lockFromNumbers(blocks: Block[], numbers: Record<string, string>): { sceneLock: SceneLock | null; plain: boolean } {
  const scenes = blocks.filter((b) => b.type === 'scene');
  const numbered = scenes.filter((b) => own(numbers, b.id)).length;
  const unique = new Set(scenes.filter((b) => own(numbers, b.id)).map((b) => numbers[b.id])).size === numbered;
  const all = scenes.length > 0 && numbered === scenes.length && unique;
  // Plain 1, 2, … N in order is what any program numbers automatically: used as is (the same numbers
  // come out unlocked). Only production numbers are frozen: letters (12A, A1, 12.1), gaps or another order.
  const plain = all && scenes.every((b, i) => numbers[b.id] === String(i + 1));
  return { sceneLock: all && !plain ? { locked: true, numbers } : null, plain };
}

/** What the import should tell the user (null = nothing). */
export function importNote(p: ParsedFdx): string | null {
  const parts: string[] = [];
  if (p.numbered > 0 && !p.sceneLock && !p.plainNumbers) parts.push(`Čísla scén ze souboru mělo ${p.numbered} z ${p.scenes} ${p.scenes === 1 ? 'scény' : 'scén'}${p.numbered === p.scenes ? ' (některá se opakovala)' : ''} – čísla nejsou zamčená, scény se číslují 1, 2, 3 …`);
  if (p.format) parts.push(`Úprava ze souboru: šablona formátu ${formatSpec(p.format).name} (změníte ji v Soubor › Stránky › Šablona formátu).`);
  else if (p.otherLayout) parts.push('Úprava prvků v souboru neodpovídá filmu (např. divadelní hra) – šablonu formátu zvolíte v Soubor › Stránky › Šablona formátu.');
  if (p.unknown > 0) parts.push(p.unknown === 1 ? '1 odstavec neznámého typu je ve scénáři jako akce.' : `${p.unknown} ${p.unknown < 5 ? 'odstavce' : 'odstavců'} neznámého typu ${p.unknown < 5 ? 'jsou' : 'je'} ve scénáři jako akce.`);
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
    const space = format ? elementStyle(t, format).space : SPACE_BEFORE[t];
    return (
      `  <ElementSettings Type="${name}">${fontSpec(style)}` +
      `<ParagraphSpec Alignment="${align}" FirstIndent="${t === 'parenthetical' ? '-0.10' : '0.00'}" Leading="Regular" LeftIndent="${inch(1.5 + g.indent)}" RightIndent="${inch(1.5 + g.indent + g.width)}" SpaceBefore="${space * 12}" Spacing="1" StartsNewPage="${newPage ? 'Yes' : 'No'}"/>` +
      `<Behavior PaginateAs="${name}" ReturnKey="${next}" Shortcut=""/></ElementSettings>`
    );
  });
}

/** Header with the page number at the right tab stop (from page 2 on, as printed), an empty footer. */
const HEADER_FOOTER = [
  '  <HeaderAndFooter FooterFirstPage="Yes" FooterVisible="No" HeaderFirstPage="No" HeaderVisible="Yes" StartingPage="1">',
  `    <Header><Paragraph Alignment="Left" FirstIndent="0.00" Leading="Regular" LeftIndent="1.50" RightIndent="7.50" SpaceBefore="0" Spacing="1" StartsNewPage="No">${FDX_TABS}<Text Font="${FDX_FONT}" Size="12">		</Text><DynamicLabel Type="Page #"/><Text Font="${FDX_FONT}" Size="12">.</Text></Paragraph></Header>`,
  `    <Footer><Paragraph Alignment="Left" FirstIndent="0.00" Leading="Regular" LeftIndent="1.50" RightIndent="7.50" SpaceBefore="0" Spacing="1" StartsNewPage="No">${FDX_TABS}<Text Font="${FDX_FONT}" Size="12"></Text></Paragraph></Footer>`,
  '  </HeaderAndFooter>',
];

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
/** `format`: the project's format template (#356, D-178) for the element settings; none = a film. */
export function toFdx(meta: TitleMeta, blocks: Block[], lock?: SceneLock, marks?: ReadonlyMap<string, readonly Span[]>, revisions?: RevisionState, format?: StoredFormat): string {
  const sets = revisionSets(revisions);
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
      out.push(para(FDX_TYPE.image, `[${FDX_IMAGE}${cap ? `: ${cap}` : ''}]`));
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
      out.push(para(b.type === 'act' && ACT_END_RE.test(b.text) ? 'End of Act' : FDX_TYPE[b.type] ?? 'Action', text, '', '', fm(text), rev(b, text)));
    }
  }
  if (dualEnd >= 0) out.push('    </DualDialogue></Paragraph>');
  out.push('  </Content>', ...sets.xml);
  const tp: [string, string][] = [
    ['Center', meta.title],
    ['Center', meta.subtitle ?? ''],
    ['Center', meta.credit],
    ['Center', meta.author],
    ['Center', meta.source],
    ['Right', meta.contactR ?? ''],
    ['Right', meta.draftDate],
    ['Left', meta.contact],
  ];
  // A title page only with something more than the credit (every project has „Scénář“ by default).
  if (tp.some(([, v]) => v?.trim() && v !== meta.credit)) {
    out.push('  <TitlePage>', '    <Content>');
    for (const [align, v] of tp) {
      for (const line of (v ?? '').trim().split('\n')) if (line.trim()) out.push(`      <Paragraph Alignment="${align}" Type="General">${FDX_TABS}<Text>${xmlText(line.trim())}</Text></Paragraph>`);
    }
    out.push('    </Content>', '  </TitlePage>');
  }
  out.push(...HEADER_FOOTER, ...elementSettings(format));
  out.push('</FinalDraft>');
  return out.join('\n') + '\n';
}
