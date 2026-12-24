/**
 * The rich text of a research note (#352 part B, D-176): pure logic, no DOM (tested in Node).
 *
 * Headings, lists and checklists are marks of a line written in the text itself („# “, „- “, „- [ ] “ /
 * „- [x] “) – an older app, the PDF, a merge of texts and a search all see plain text; the editor draws them
 * formatted and hides the marks. Bold, italic and underline are spans outside the text (textmarks.ts, D-175),
 * kept with the note (`ResearchNote.fm`). A picture is a line of its own `![caption](address)`: the address
 * (D-084) names the picture in the project's pictures (`Project.scriptImages`, D-177) – one copy however many
 * notes show it; in a shared project it is in `img/<address>` and the note's record carries only the reference.
 */
import { isAddress } from './cloud/doclayout';
import { addMark, covers, removeMark, shift, sliceSpans, tidy, insertSpans, type Pending, type Span, type StyleKind } from './textmarks';
import { clipText } from './shorttext';

/** The kinds of spans a note keeps (others – a highlight, a footnote pasted from the script – are dropped). */
export const NOTE_MARKS: readonly StyleKind[] = ['bold', 'italic', 'underline'];
/** At most this many different pictures in one note (owner's decision Q4 a, D-176). */
export const NOTE_IMAGES_MAX = 20;
/** The longer side of a picture put into a note (px; downscaled so that it fits MAX_IMAGE_BYTES – D-106). */
export const NOTE_IMAGE_PX = 1600;

export type LineKind = 'p' | 'h1' | 'h2' | 'h3' | 'ul' | 'todo' | 'done' | 'img';
/** The kinds a command sets on lines (a picture line is never made by one). */
export type SetKind = Exclude<LineKind, 'img'>;

export interface Line {
  /** Offsets of the line in the text (`end` = before its „\n“ or the end of the text). */
  start: number;
  end: number;
  kind: LineKind;
  /** Length of the line's mark (hidden by the editor); a picture line is a mark as a whole. */
  pre: number;
  /** A picture line: the picture's address and its caption. */
  img?: string;
  alt?: string;
}

const IMG_LINE = /^!\[([^\]\n]{0,300})\]\((1\.[0-9a-f]{32})\)$/;
const MARKS: Record<Exclude<SetKind, 'p'>, string> = { h1: '# ', h2: '## ', h3: '### ', ul: '- ', todo: '- [ ] ', done: '- [x] ' };

/** The kind and mark of one line of text. */
export function lineKind(line: string): Pick<Line, 'kind' | 'pre' | 'img' | 'alt'> {
  const h = /^(#{1,3}) /.exec(line);
  if (h) return { kind: `h${h[1].length}` as LineKind, pre: h[0].length };
  const c = /^[-*] \[([ xX])\] /.exec(line);
  if (c) return { kind: c[1] === ' ' ? 'todo' : 'done', pre: c[0].length };
  if (/^[-*] /.test(line)) return { kind: 'ul', pre: 2 };
  const i = IMG_LINE.exec(line);
  if (i && isAddress(i[2])) return { kind: 'img', pre: line.length, img: i[2], alt: i[1] };
  return { kind: 'p', pre: 0 };
}

/** The lines of a text with their kinds. */
export function noteLines(text: string): Line[] {
  const out: Line[] = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    const end = nl < 0 ? text.length : nl;
    out.push({ start, end, ...lineKind(text.slice(start, end)) });
    if (nl < 0) return out;
    start = nl + 1;
  }
}

/** The index of the line holding offset `pos` (a „\n“ belongs to the line it ends). */
export function lineAt(lines: readonly Line[], pos: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].start <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The text without the marks of its lines (a search, a preview, a plain export); a picture = its caption. */
export function plainNote(text: string): string {
  return noteLines(text)
    .map((l) => (l.kind === 'img' ? (l.alt ?? '') : (l.kind === 'todo' ? '☐ ' : l.kind === 'done' ? '☑ ' : l.kind === 'ul' ? '• ' : '') + text.slice(l.start + l.pre, l.end)))
    .join('\n');
}

/** The addresses of the pictures a note's text shows (in order, each once). */
export function noteImages(text: string): string[] {
  if (!text.includes('![')) return [];
  const out = new Set<string>();
  for (const l of noteLines(text)) if (l.img) out.add(l.img);
  return [...out];
}

const ANY_IMG = /!\[[^\]\n]{0,300}\]\((1\.[0-9a-f]{32})\)/g;

/**
 * The addresses of the pictures a note's text keeps – anywhere in it, not only on lines of their own (a conflict's
 * marks, a merge or a paste may leave a picture's line joined with text; the picture is never lost for it). The
 * editor shows only whole lines (noteImages); this is what saving, merging and sharing keep.
 */
export function keptNoteImages(text: string): string[] {
  if (!text.includes('![')) return [];
  const out = new Set<string>();
  for (const m of text.matchAll(ANY_IMG)) out.add(m[1]);
  return [...out];
}

/** A line showing a picture (the caption without characters that would end it). */
export const imageLine = (address: string, alt = ''): string => `![${clipText(alt.replace(/[\]\n\r]/g, ' '), 300)}](${address})`;

// ------------------------------------------------------------------ the document and its edits

/** A note's text with its spans and the selection in it (offsets of the text). */
export interface NoteDoc {
  text: string;
  spans: Span[];
}
export interface Edited extends NoteDoc {
  /** The selection after the edit. */
  s: number;
  e: number;
}

/** A note's spans as kept: only the kinds a note has, inside the text, in the canonical form. */
export const noteSpans = (spans: readonly Span[] | undefined, len: number): Span[] => tidy((spans ?? []).filter((m) => (NOTE_MARKS as readonly string[]).includes(m.k)), len);

/** Marks never cover a line's hidden mark (a heading's „# “, a list item's „- “, a picture line). */
export function bareMarks(text: string, spans: readonly Span[]): Span[] {
  let out = [...spans];
  if (!out.length) return out;
  for (const l of noteLines(text)) {
    if (!l.pre) continue;
    const a = l.start;
    const b = l.start + l.pre;
    for (const k of NOTE_MARKS) if (out.some((m) => m.k === k && m.s < b && m.e > a)) out = removeMark(out, text.length, a, b, k);
  }
  return out;
}

/** [s, e) replaced by `ins` (typed with `pending` – a format switched on with no selection). */
export function replace(d: NoteDoc, s: number, e: number, ins: string, pending?: Pending | null, insSpans?: readonly Span[]): Edited {
  const a = Math.max(0, Math.min(s, e, d.text.length));
  const b = Math.min(d.text.length, Math.max(s, e));
  const text = d.text.slice(0, a) + ins + d.text.slice(b);
  let spans: Span[];
  if (insSpans) {
    const cut = shift(d.spans, d.text, d.text.slice(0, a) + d.text.slice(b), null, a);
    spans = insertSpans(cut, text.length - ins.length, a, ins.length, noteSpans(insSpans, ins.length));
  } else spans = shift(d.spans, d.text, text, pending, a + ins.length);
  return { text, spans: bareMarks(text, noteSpans(spans, text.length)), s: a + ins.length, e: a + ins.length };
}

/** Text typed, pasted or dropped over [s, e): at a picture line (a caret after a picture) on a new line after it. */
export function insert(d: NoteDoc, s: number, e: number, ins: string, pending?: Pending | null, insSpans?: readonly Span[]): Edited {
  if (s === e) {
    const lines = noteLines(d.text);
    const l = lines[lineAt(lines, s)];
    if (l.kind === 'img') return replace(d, l.end, l.end, `\n${ins}`, pending, insSpans ? [...insSpans].map((m) => ({ ...m, s: m.s + 1, e: m.e + 1 })) : undefined);
  }
  return replace(d, s, e, ins, pending, insSpans);
}

/** Where the caret may stand in a line: its content (after the mark); a picture line: its end. */
export const contentStart = (l: Line): number => l.start + l.pre;

/** Enter at the caret / over a selection: a list goes on (an empty item ends it); a heading is followed by text. */
export function enter(d: NoteDoc, s: number, e: number): Edited {
  const a = Math.min(s, e);
  const b = Math.max(s, e);
  const lines = noteLines(d.text);
  const l = lines[lineAt(lines, a)];
  if (a === b && l.kind !== 'img' && l.kind !== 'p') {
    const list = l.kind === 'ul' || l.kind === 'todo' || l.kind === 'done';
    // An empty item ends the list; Enter at the start of a filled line puts an empty line above it.
    if (list && l.end === contentStart(l)) return { ...replace(d, l.start, l.end, ''), s: l.start, e: l.start };
    if (a <= contentStart(l) && l.end > contentStart(l)) {
      const r = replace(d, l.start, l.start, '\n');
      return { ...r, s: contentStart(l) + 1, e: contentStart(l) + 1 };
    }
    if (list) return replace(d, a, a, `\n${l.kind === 'ul' ? MARKS.ul : MARKS.todo}`);
  }
  // On a picture line: a new line after it.
  if (a === b && l.kind === 'img') return replace(d, l.end, l.end, '\n');
  return replace(d, a, b, '\n');
}

/** One character (a surrogate pair as one) before / after `pos`. */
const charBefore = (t: string, pos: number) => (pos >= 2 && /[\uDC00-\uDFFF]/.test(t[pos - 1]) && /[\uD800-\uDBFF]/.test(t[pos - 2]) ? 2 : 1);
const charAfter = (t: string, pos: number) => (/[\uD800-\uDBFF]/.test(t[pos] ?? '') && /[\uDC00-\uDFFF]/.test(t[pos + 1] ?? '') ? 2 : 1);

/** A word before / after `pos` (with the spaces next to it) – Ctrl+Backspace / Ctrl+Delete. */
function wordBefore(t: string, pos: number, floor: number): number {
  let i = pos;
  while (i > floor && /\s/.test(t[i - 1]) && t[i - 1] !== '\n') i--;
  while (i > floor && !/\s/.test(t[i - 1])) i--;
  return i === pos ? Math.max(floor, pos - 1) : i;
}
function wordAfter(t: string, pos: number, ceil: number): number {
  let i = pos;
  while (i < ceil && /\s/.test(t[i]) && t[i] !== '\n') i++;
  while (i < ceil && !/\s/.test(t[i])) i++;
  return i === pos ? Math.min(ceil, pos + 1) : i;
}

/**
 * Backspace (`word`: Ctrl+Backspace). Over a selection: deletes it. At the start of a line's content: removes
 * the line's mark (a list item becomes text); at the start of a line: joins it to the line before – a picture
 * line before it goes as a whole.
 */
export function backspace(d: NoteDoc, s: number, e: number, word = false): Edited {
  if (s !== e) return replace(d, s, e, '');
  const lines = noteLines(d.text);
  const i = lineAt(lines, s);
  const l = lines[i];
  if (l.kind !== 'p' && l.kind !== 'img' && s <= contentStart(l)) return { ...replace(d, l.start, contentStart(l), ''), s: l.start, e: l.start };
  if (s <= l.start || l.kind === 'img') {
    if (l.kind === 'img') return { ...replace(d, l.start, Math.min(d.text.length, l.end + (i < lines.length - 1 ? 1 : 0)), ''), s: l.start, e: l.start };
    if (i === 0) return { ...d, s, e };
    const prev = lines[i - 1];
    if (prev.kind === 'img') return { ...replace(d, prev.start, l.start, ''), s: prev.start, e: prev.start };
    return replace(d, l.start - 1, l.start, '');
  }
  const from = word ? wordBefore(d.text, s, contentStart(l)) : s - charBefore(d.text, s);
  return replace(d, Math.max(contentStart(l), from), s, '');
}

/** Delete (`word`: Ctrl+Delete). At the end of a line: the next line joins it without its mark (a picture goes). */
export function del(d: NoteDoc, s: number, e: number, word = false): Edited {
  if (s !== e) return replace(d, s, e, '');
  const lines = noteLines(d.text);
  const i = lineAt(lines, s);
  const l = lines[i];
  // After a picture: the next line if it is a picture or empty, else nothing (text never joins a picture line).
  if (l.kind === 'img') {
    const next = lines[i + 1];
    if (next && (next.kind === 'img' || next.end === next.start)) return { ...replace(d, l.end, next.end, ''), s, e: s };
    return { ...d, s, e };
  }
  if (s >= l.end) {
    const next = lines[i + 1];
    if (!next) return { ...d, s, e };
    if (next.kind === 'img') return { ...replace(d, l.end, next.end, ''), s, e: s };
    return { ...replace(d, l.end, contentStart(next), ''), s, e: s };
  }
  const to = word ? wordAfter(d.text, s, l.end) : s + charAfter(d.text, s);
  return { ...replace(d, s, Math.min(l.end, to), ''), s, e: s };
}

/** The lines a selection touches (indexes). */
function touched(lines: readonly Line[], s: number, e: number): number[] {
  const a = lineAt(lines, Math.min(s, e));
  const b = lineAt(lines, Math.max(s, e));
  const out: number[] = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}

/** Lines' marks replaced (from the last one: offsets before it stay); the selection follows its text. */
function setMarks(d: NoteDoc, s: number, e: number, marks: Map<number, string>): Edited {
  const lines = noteLines(d.text);
  let cur: NoteDoc = d;
  let a = Math.min(s, e);
  let b = Math.max(s, e);
  for (const i of [...marks.keys()].sort((x, y) => y - x)) {
    const l = lines[i];
    const m = marks.get(i)!;
    const old = l.pre;
    cur = replace(cur, l.start, l.start + old, m);
    const moved = (p: number) => (p <= l.start ? p : p < l.start + old ? l.start + m.length : p + m.length - old);
    a = moved(a);
    b = moved(b);
  }
  return { ...cur, s: a, e: b };
}

/** The kinds of the lines a selection touches (picture lines left out). */
export function touchedKinds(d: NoteDoc, s: number, e: number): LineKind[] {
  const lines = noteLines(d.text);
  return touched(lines, s, e)
    .map((i) => lines[i].kind)
    .filter((k) => k !== 'img');
}

/**
 * A kind set on the lines a selection touches (a heading, a list, a checklist, text). Every touched line
 * already of that kind: back to text. A checklist: lines already in it are ticked, ticked ones unticked
 * (one key for both – D-176); `again` = the key has just unticked them – the third press removes the
 * checklist (#486). Picture lines stay.
 */
export function setKind(d: NoteDoc, s: number, e: number, kind: SetKind, again = false): Edited {
  const lines = noteLines(d.text);
  const idx = touched(lines, s, e).filter((i) => lines[i].kind !== 'img');
  if (!idx.length) return { ...d, s, e };
  const kinds = idx.map((i) => lines[i].kind);
  let to: (k: LineKind) => SetKind;
  if (kind === 'todo') {
    if (!kinds.every((k) => k === 'todo' || k === 'done')) to = () => 'todo';
    else if (again && kinds.every((k) => k === 'todo')) to = () => 'p';
    else if (kinds.every((k) => k === 'done')) to = () => 'todo';
    else to = () => 'done';
  } else if (kinds.every((k) => k === kind)) to = () => 'p';
  else to = () => kind;
  const marks = new Map<number, string>();
  for (const i of idx) {
    const k = to(lines[i].kind);
    const m = k === 'p' ? '' : MARKS[k];
    if (d.text.slice(lines[i].start, lines[i].start + lines[i].pre) !== m) marks.set(i, m);
  }
  return setMarks(d, s, e, marks);
}

/** A checklist item ticked / unticked (a click on its box): the same length – spans stay. */
export function toggleDone(d: NoteDoc, line: number): NoteDoc | null {
  const lines = noteLines(d.text);
  const l = lines[line];
  if (!l || (l.kind !== 'todo' && l.kind !== 'done')) return null;
  const m = l.kind === 'todo' ? MARKS.done : MARKS.todo;
  const text = d.text.slice(0, l.start) + m + d.text.slice(l.start + l.pre);
  // Same length when the mark was written as the app writes it; else shifted.
  return { text, spans: bareMarks(text, noteSpans(text.length === d.text.length ? d.spans : shift(d.spans, d.text, text), text.length)) };
}

/** The kind the caret's line has (the toolbar shows it). */
export function kindAt(d: NoteDoc, pos: number): LineKind {
  const lines = noteLines(d.text);
  return lines[lineAt(lines, pos)].kind;
}

/**
 * Whether every visible character of [s, e) has the kind – the hidden marks of lines, pictures and line breaks
 * are never formatted, so they don't count. Nothing visible: false.
 */
export function coversVisible(d: NoteDoc, s: number, e: number, k: StyleKind): boolean {
  let any = false;
  for (const l of noteLines(d.text)) {
    if (l.kind === 'img') continue;
    const a = Math.max(s, contentStart(l));
    const b = Math.min(e, l.end);
    if (b <= a) continue;
    any = true;
    if (!covers(d.spans, a, b, k)) return false;
  }
  return any;
}

/** Bold / italic / underline over a selection: on unless all of it has it already (then off). */
export function toggleMark(d: NoteDoc, s: number, e: number, k: StyleKind): NoteDoc {
  const a = Math.min(s, e);
  const b = Math.max(s, e);
  if (a === b) return d;
  const on = !coversVisible(d, a, b, k);
  // The hidden marks of lines are never formatted (a heading's „# “ stays plain).
  const spans = on ? addMark(d.spans, d.text.length, a, b, k) : removeMark(d.spans, d.text.length, a, b, k);
  return { text: d.text, spans: bareMarks(d.text, noteSpans(spans, d.text.length)) };
}

/**
 * Pictures put in at the caret: each a line of its own (the caret's line is split when it has text after the
 * caret, a line with text before it is followed). The caret after the last one.
 */
export function insertImages(d: NoteDoc, pos: number, addresses: readonly string[]): Edited {
  if (!addresses.length) return { ...d, s: pos, e: pos };
  const lines = noteLines(d.text);
  const l = lines[lineAt(lines, pos)];
  const body = addresses.map((h) => imageLine(h)).join('\n');
  // A picture line, or an empty line of text: after / instead of it.
  if (l.kind === 'img') return replace(d, l.end, l.end, `\n${body}`);
  if (l.end === l.start) {
    const r = replace(d, l.start, l.end, body);
    return r;
  }
  const at = Math.max(pos, contentStart(l));
  // A line with a mark (a list item, a heading): never into its mark – an empty one is replaced, before its
  // content the pictures go above it.
  if (l.pre && l.end === contentStart(l)) return replace(d, l.start, l.end, body);
  if (l.pre && at === contentStart(l)) {
    const r = replace(d, l.start, l.start, `${body}\n`);
    const end = l.start + body.length;
    return { ...r, s: end, e: end };
  }
  const before = at > contentStart(l);
  const after = at < l.end;
  const ins = `${before ? '\n' : ''}${body}${after ? '\n' : ''}`;
  const r = replace(d, at, at, ins);
  const end = at + ins.length - (after ? 1 : 0);
  return { ...r, s: end, e: end };
}

/** The piece [s, e) of a note as copied (its text and spans). */
export const sliceNote = (d: NoteDoc, s: number, e: number): NoteDoc => ({ text: d.text.slice(s, e), spans: sliceSpans(d.spans, s, e) });

/** The caret put where it may stand: never inside a line's hidden mark (moved to the content's start). */
export function fitCaret(text: string, pos: number): number {
  const p = Math.max(0, Math.min(pos, text.length));
  const lines = noteLines(text);
  const l = lines[lineAt(lines, p)];
  if (l.kind === 'img') return l.end;
  return Math.max(p, contentStart(l));
}

/**
 * The pictures research notes show, as holders of pictures like the script's image paragraphs (D-177): the
 * project keeps exactly the pictures something shows (`keptImages`), the shared document writes and keeps
 * them in `img/<address>` (one copy for the script and every note).
 */
export function notePictures(notes: readonly { text?: unknown }[] | undefined): { type: 'image'; img: { src: string; w: number; h: number } }[] {
  const out = new Map<string, { type: 'image'; img: { src: string; w: number; h: number } }>();
  for (const n of notes ?? []) if (typeof n.text === 'string') for (const h of keptNoteImages(n.text)) if (!out.has(h)) out.set(h, { type: 'image', img: { src: h, w: 1, h: 1 } });
  return [...out.values()];
}
