/**
 * Text formatting as ranges beside the text (#353, D-175): bold, italic, underline, strikethrough and coloured
 * highlights. The text itself stays a plain string – a mark is `{ s, e, k, c? }` over the characters [s, e) of
 * one text. In the project a script element's marks are `TextMark`s `{ blockId, start, end, kind, color? }`
 * (`Project.textMarks`, the pattern of citations and ScriptNotes).
 *
 * The functions here are pure and work on one text and its spans, so other texts can use them too: footnotes
 * (#24 – a further kind over the word the note belongs to) and the rich text of research notes (#11 – the
 * spans of a note's text inside its record). Typing moves the spans with the text (`shift`); text typed right
 * after formatted text takes its format (as in a word processor).
 */
import { clipText, wellFormed } from './shorttext';
import { inPair, textDiff } from './textdiff';

export type StyleKind = 'bold' | 'italic' | 'underline' | 'strike';
/**
 * `footnote` (#359, D-177): a footnote whose mark (its number) stands right after the one character it covers –
 * the note's text is in the span (`n`). It moves with the text as formatting does, never spreads to typed text
 * and goes with its character.
 */
export type MarkKind = StyleKind | 'highlight' | 'footnote';
export const STYLE_KINDS: readonly StyleKind[] = ['bold', 'italic', 'underline', 'strike'];
export const MARK_KINDS: readonly MarkKind[] = [...STYLE_KINDS, 'highlight', 'footnote'];

/** A footnote: its id (stable through edits, for the bubble) and its text. */
export interface FootNote {
  id: string;
  text: string;
}
/** The longest text of a footnote (it always fits on a page). */
export const FOOTNOTE_MAX = 1000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** A footnote as this app keeps it (a valid id, a text within the limit, one line); null = none. */
export function cleanFootNote(v: unknown): FootNote | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== 'string' || !ID_RE.test(o.id) || typeof o.text !== 'string') return null;
  return { id: o.id, text: clipText(wellFormed(o.text).replace(/[\r\n\t]+/g, ' '), FOOTNOTE_MAX) };
}
const sameNote = (a: FootNote | undefined, b: FootNote | undefined) => (a?.id ?? '') === (b?.id ?? '') && (a?.text ?? '') === (b?.text ?? '');

export type HlColor = 'yellow' | 'green' | 'blue' | 'pink' | 'orange' | 'violet';
/** The highlight colours: a fixed palette (the themes draw them – format.css), never a colour of its own. */
export const HL_COLORS: readonly { id: HlColor; label: string; rgb: string }[] = [
  { id: 'yellow', label: 'Žlutá', rgb: '#ffe066' },
  { id: 'green', label: 'Zelená', rgb: '#a6e3a1' },
  { id: 'blue', label: 'Modrá', rgb: '#a5d8ff' },
  { id: 'pink', label: 'Růžová', rgb: '#fcc2d7' },
  { id: 'orange', label: 'Oranžová', rgb: '#ffc078' },
  { id: 'violet', label: 'Fialová', rgb: '#d0bfff' },
];
export const isHlColor = (v: unknown): v is HlColor => typeof v === 'string' && HL_COLORS.some((c) => c.id === v);

/** One mark over the characters [s, e) of a text; `c` = the colour of a highlight. */
export interface Span {
  s: number;
  e: number;
  k: MarkKind;
  c?: HlColor;
  /** A footnote's id and text (kind `footnote`). */
  n?: FootNote;
}

/** A mark of a script element as the project keeps it (outside the text, D-175). */
export interface TextMark {
  blockId: string;
  start: number;
  end: number;
  kind: MarkKind;
  color?: HlColor;
  /** A footnote (kind `footnote`, #359): its id and text. */
  note?: FootNote;
}

/** Limits of what a file or a collaborator may bring (validation drops the rest). */
export const MARK_LIMITS = { perText: 2000, total: 200_000 } as const;

/** The format of a piece of text. */
export type Format = Partial<Record<StyleKind, true>> & { highlight?: HlColor; fn?: FootNote };
/** A piece of text with one format. */
export interface Run {
  t: string;
  f: Format;
}
/** What the next typed text gets beside what it would take over (Ctrl+B with no selection): true / a colour = on, false = off. */
export type Pending = Partial<Record<StyleKind, boolean>> & { highlight?: HlColor | false };

const isKind = (k: unknown): k is MarkKind => typeof k === 'string' && (MARK_KINDS as readonly string[]).includes(k);
const sameKind = (a: Span, b: Span) => a.k === b.k && (a.k !== 'highlight' || a.c === b.c) && (a.k !== 'footnote' || sameNote(a.n, b.n));

/**
 * The one changed region a -> b (common prefix and suffix). With `caret` (where the caret is in b after the
 * edit) a region that could as well sit earlier among repeated characters („Anna“ minus an „n“) is put where the
 * edit ended at the caret – only ever the same region moved, never a larger one.
 */
export function diffText(a: string, b: string, caret?: number): { p: number; oldEnd: number; newEnd: number } {
  const out = textDiff(a, b);
  const { p } = out;
  const s = a.length - out.oldEnd;
  if (caret === undefined || !Number.isInteger(caret)) return out;
  // The region ends at the caret: what was typed ends there, a deletion sits right at it.
  const want = Math.max(0, caret - Math.max(0, out.newEnd - out.p));
  if (want >= p) return out;
  const k = p - want;
  // Moving it back by k needs the k characters before it to repeat at its end (in both texts).
  if (a.length - s - k < 0 || b.length - s - k < 0) return out;
  for (let i = 0; i < k; i++) {
    if (a.charCodeAt(want + i) !== a.charCodeAt(out.oldEnd - k + i) || b.charCodeAt(want + i) !== b.charCodeAt(out.newEnd - k + i)) return out;
  }
  const moved = { p: want, oldEnd: out.oldEnd - k, newEnd: out.newEnd - k };
  // (Never into an emoji: repeated ones share their halves.)
  return inPair(a, want) || inPair(b, want) || inPair(a, moved.oldEnd) || inPair(b, moved.newEnd) ? out : moved;
}

/** Removes [s, e) from the spans of one kind (all kinds but footnotes when `k` is absent), splitting where needed. */
function cut(spans: readonly Span[], s: number, e: number, k?: MarkKind): Span[] {
  const out: Span[] = [];
  for (const m of spans) {
    if ((k ? m.k !== k : m.k === 'footnote') || m.e <= s || m.s >= e) out.push(m);
    else {
      if (m.s < s) out.push({ ...m, e: s });
      if (m.e > e) out.push({ ...m, s: e });
    }
  }
  return out;
}

/** Plain order of code units (the same on every device – never by locale). */
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The spans in one canonical form: inside the text, not empty, same kinds joined where they touch, sorted by
 * kind and start. Highlights never overlap – a later one wins over an earlier one where they meet.
 */
export function tidy(spans: readonly Span[], len: number): Span[] {
  let hl: Span[] = [];
  let hlEnd = 0;
  const style: Span[] = [];
  for (const raw of spans) {
    const s = Math.max(0, Math.min(raw.s, len));
    const e = Math.max(0, Math.min(raw.e, len));
    if (!(e > s) || !isKind(raw.k)) continue;
    if (raw.k === 'footnote') {
      // One character: its mark stands right after it.
      const n = cleanFootNote(raw.n);
      if (n) style.push({ s: e - 1, e, k: 'footnote', n });
      continue;
    }
    if (raw.k === 'highlight') {
      if (!isHlColor(raw.c)) continue;
      // Past every earlier one (what runs give, in order) needs no cutting – keeps long lists linear.
      if (s < hlEnd) hl = cut(hl, s, e);
      hlEnd = Math.max(hlEnd, e);
      hl.push({ s, e, k: 'highlight', c: raw.c });
    } else style.push({ s, e, k: raw.k });
  }
  const all = [...style, ...hl].sort((a, b) => MARK_KINDS.indexOf(a.k) - MARK_KINDS.indexOf(b.k) || a.s - b.s || (a.c ?? '').localeCompare(b.c ?? '') || byCode(a.n?.id ?? '', b.n?.id ?? ''));
  const out: Span[] = [];
  for (const m of all) {
    const last = out[out.length - 1];
    // Two footnotes never share a character: the first one there stays.
    if (m.k === 'footnote' && last?.k === 'footnote' && last.s === m.s) continue;
    if (last && sameKind(last, m) && last.e >= m.s && m.k !== 'footnote') last.e = Math.max(last.e, m.e);
    else out.push({ ...m });
  }
  return out;
}

/** Whether two lists of spans are the same (both tidy). */
export function sameSpans(a: readonly Span[] | undefined, b: readonly Span[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  if (x.length !== y.length) return false;
  return x.every((m, i) => m.s === y[i].s && m.e === y[i].e && m.k === y[i].k && (m.c ?? '') === (y[i].c ?? '') && sameNote(m.n, y[i].n));
}

/** A short text of the spans (for comparing and remembering what is drawn). */
export const spansKey = (spans: readonly Span[] | undefined): string => (spans ?? []).map((m) => `${m.k[0]}${m.c ?? ''}${m.n ? `${m.n.id}:${m.n.text.length}:${textHash(m.n.text)}|` : ''}${m.s}-${m.e}`).join(',');

/** A short hash of a text (a footnote's, in `spansKey`). */
function textHash(t: string): string {
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/**
 * The spans after the text changed `oldText` -> `newText` (any edit: typing, deleting, a replacement).
 * Inserted text takes the format of the character before it (at the start of a text the one after it; over a
 * replaced selection its first character's) – `pending` (a format switched with no selection) then turns kinds
 * on or off for it.
 */
export function shift(spans: readonly Span[], oldText: string, newText: string, pending?: Pending | null, caret?: number): Span[] {
  if (oldText === newText) return tidy(spans, newText.length);
  const { p, oldEnd, newEnd } = diffText(oldText, newText, caret);
  const delta = newText.length - oldText.length;
  const ins = newEnd > p;
  const anchor = oldEnd > p ? p : p > 0 ? p - 1 : 0;
  const hasAnchor = ins && anchor < oldText.length;
  let out: Span[] = [];
  for (const m of spans) {
    // A footnote never spreads to typed text (its mark stays after its character).
    const inherit = hasAnchor && m.k !== 'footnote' && m.s <= anchor && anchor < m.e;
    let s = m.s < p ? m.s : m.s >= oldEnd ? m.s + delta : newEnd;
    let e = m.e <= p ? m.e : m.e >= oldEnd ? m.e + delta : p;
    if (inherit) {
      s = Math.min(s, p);
      e = Math.max(e, newEnd);
    }
    if (e > s) out.push({ ...m, s, e });
  }
  if (ins && pending) out = applyPending(out, p, newEnd, pending);
  return tidy(out, newText.length);
}

/**
 * The spans after a change that may touch several places of the text (a panel's rename, a replacement): the
 * changed middle aligned word by word, each changed place shifted on its own – formatting between two changed
 * places stays on its words. One place (or a very long middle): as `shift`.
 */
export function shiftMany(spans: readonly Span[], oldText: string, newText: string): Span[] {
  if (oldText === newText) return tidy(spans, newText.length);
  const hunks = changedPlaces(oldText, newText);
  if (!hunks || hunks.length < 2) return shift(spans, oldText, newText);
  // From the last place to the first: the offsets before each one are still the old text's.
  let cur = oldText;
  let out: Span[] = [...spans];
  for (let k = hunks.length - 1; k >= 0; k--) {
    const h = hunks[k];
    const next = cur.slice(0, h.a) + newText.slice(h.b, h.be) + cur.slice(h.ae);
    out = shift(out, cur, next, null, h.a + (h.be - h.b));
    cur = next;
  }
  return cur === newText ? out : shift(spans, oldText, newText);
}

/** The places two texts differ in, found word by word: `a`–`ae` of the old one is `b`–`be` of the new one. null = not found out. */
export function changedPlaces(oldText: string, newText: string): { a: number; ae: number; b: number; be: number }[] | null {
  const { p, oldEnd, newEnd } = diffText(oldText, newText);
  const tok = (t: string) => t.split(/(\s+)/).filter((x) => x);
  const A = tok(oldText.slice(p, oldEnd));
  const B = tok(newText.slice(p, newEnd));
  if (!A.length || !B.length || A.length * B.length > 250_000) return null;
  // Longest common run of words (dynamic programming from the end).
  const w = B.length + 1;
  const L = new Uint32Array((A.length + 1) * w);
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  if (!L[0]) return null;
  // The changed places between the common words, in offsets of the two texts.
  const hunks: { a: number; ae: number; b: number; be: number }[] = [];
  let i = 0;
  let j = 0;
  let ao = p;
  let bo = p;
  let open: { a: number; b: number } | null = null;
  const close = () => {
    if (open && (ao > open.a || bo > open.b)) hunks.push({ a: open.a, ae: ao, b: open.b, be: bo });
    open = null;
  };
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) {
      close();
      ao += A[i++].length;
      bo += B[j++].length;
    } else {
      if (!open) open = { a: ao, b: bo };
      if (j >= B.length || (i < A.length && L[(i + 1) * w + j] >= L[i * w + j + 1])) ao += A[i++].length;
      else bo += B[j++].length;
    }
  }
  close();
  return hunks;
}

function applyPending(spans: Span[], s: number, e: number, pending: Pending): Span[] {
  let out = spans;
  for (const k of STYLE_KINDS) {
    if (pending[k] === undefined) continue;
    out = cut(out, s, e, k);
    if (pending[k]) out.push({ s, e, k });
  }
  if (pending.highlight !== undefined) {
    out = cut(out, s, e, 'highlight');
    if (pending.highlight) out.push({ s, e, k: 'highlight', c: pending.highlight });
  }
  return out;
}

/** Adds a mark over [s, e) (a highlight replaces another colour there). */
export function addMark(spans: readonly Span[], len: number, s: number, e: number, k: MarkKind, c?: HlColor): Span[] {
  if (k === 'highlight' && !isHlColor(c)) return tidy(spans, len);
  const base = k === 'highlight' ? cut(spans, s, e, 'highlight') : [...spans];
  base.push(k === 'highlight' ? { s, e, k, c } : { s, e, k });
  return tidy(base, len);
}

/** Removes a kind over [s, e). */
export function removeMark(spans: readonly Span[], len: number, s: number, e: number, k: MarkKind): Span[] {
  return tidy(cut(spans, s, e, k), len);
}

/** Removes every mark over [s, e) („Vymazat formátování“). */
export function clearMarks(spans: readonly Span[], len: number, s: number, e: number): Span[] {
  return tidy(cut(spans, s, e), len);
}

/** Whether every character of [s, e) has the kind (a highlight: of colour `c` when given). An empty range: false. */
export function covers(spans: readonly Span[], s: number, e: number, k: MarkKind, c?: HlColor): boolean {
  if (!(e > s)) return false;
  let at = s;
  for (const m of [...spans].filter((x) => x.k === k && (!c || x.c === c)).sort((a, b) => a.s - b.s)) {
    if (m.s > at) return false;
    if (m.e > at) at = m.e;
    if (at >= e) return true;
  }
  return at >= e;
}

/** The format of the character at `i` (none past the text). */
export function formatAt(spans: readonly Span[], i: number): Format {
  const f: Format = {};
  for (const m of spans) {
    if (m.s <= i && i < m.e) {
      if (m.k === 'highlight') f.highlight = m.c;
      else if (m.k === 'footnote') f.fn = m.n;
      else f[m.k] = true;
    }
  }
  return f;
}

/** The format text typed at `pos` takes over (the character before it; at the start the one after it). */
export function typingFormat(spans: readonly Span[], textLength: number, pos: number): Format {
  if (!textLength) return {};
  const { fn: _fn, ...f } = formatAt(spans, pos > 0 ? pos - 1 : 0);
  return f;
}

/** The spans of [s, e) of a text, as spans of that piece (copying, splitting an element). */
export function sliceSpans(spans: readonly Span[], s: number, e: number): Span[] {
  const out: Span[] = [];
  for (const m of spans) {
    const a = Math.max(m.s, s);
    const b = Math.min(m.e, e);
    if (b > a) out.push({ ...m, s: a - s, e: b - s });
  }
  return tidy(out, Math.max(0, e - s));
}

/** The spans of two texts joined (`a` of length `aLen` followed by `b`). */
export function joinSpans(a: readonly Span[], aLen: number, b: readonly Span[], bLen: number): Span[] {
  return tidy([...a, ...b.map((m) => ({ ...m, s: m.s + aLen, e: m.e + aLen }))], aLen + bLen);
}

/** The spans after `insSpans` (of an inserted text of length `insLen`) were put in at `at`: theirs replace any format there. */
export function insertSpans(spans: readonly Span[], textLen: number, at: number, insLen: number, insSpans: readonly Span[]): Span[] {
  const moved: Span[] = [];
  for (const m of spans) {
    if (m.e <= at) moved.push(m);
    else if (m.s >= at) moved.push({ ...m, s: m.s + insLen, e: m.e + insLen });
    else {
      moved.push({ ...m, e: at });
      moved.push({ ...m, s: at + insLen, e: m.e + insLen });
    }
  }
  return tidy([...moved, ...insSpans.map((m) => ({ ...m, s: m.s + at, e: m.e + at }))], textLen + insLen);
}

/** The text as pieces of one format each, by code unit (drawing, printing and export: `wholeRuns`). */
export function toRuns(text: string, spans: readonly Span[]): Run[] {
  if (!text) return [];
  if (!spans.length) return [{ t: text, f: {} }];
  const cuts = new Set<number>([0, text.length]);
  for (const m of spans) {
    if (m.s > 0 && m.s < text.length) cuts.add(m.s);
    if (m.e > 0 && m.e < text.length) cuts.add(m.e);
  }
  const at = [...cuts].sort((a, b) => a - b);
  const out: Run[] = [];
  for (let i = 0; i < at.length - 1; i++) {
    const f = formatAt(spans, at[i]);
    const last = out[out.length - 1];
    if (last && sameFormat(last.f, f)) last.t += text.slice(at[i], at[i + 1]);
    else out.push({ t: text.slice(at[i], at[i + 1]), f });
  }
  return out;
}

/**
 * As `toRuns` for drawing, printing, export and the shared text: an emoji is always whole in one piece (#614) – a style
 * reaching only one half of it goes by the first half, a footnote on it has the whole emoji.
 */
export const wholeRuns = (text: string, spans: readonly Span[]): Run[] => toRuns(text, wholeSpans(text, spans));

/** The spans of `wholeRuns`: their ends never inside an emoji. */
export function wholeSpans(text: string, spans: readonly Span[]): Span[] {
  const up = (i: number) => (inPair(text, i) ? i + 1 : i);
  return spans.map((m) => ({ ...m, s: m.k === 'footnote' && inPair(text, m.s) ? m.s - 1 : up(m.s), e: up(m.e) })).filter((m) => m.e > m.s);
}

export function sameFormat(a: Format, b: Format): boolean {
  return STYLE_KINDS.every((k) => !!a[k] === !!b[k]) && (a.highlight ?? '') === (b.highlight ?? '') && sameNote(a.fn, b.fn);
}

/** The spans of pieces of text (the inverse of toRuns). */
export function fromRuns(runs: readonly Run[]): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const r of runs) {
    const e = at + r.t.length;
    if (e > at) {
      for (const k of STYLE_KINDS) if (r.f[k]) out.push({ s: at, e, k });
      if (r.f.highlight && isHlColor(r.f.highlight)) out.push({ s: at, e, k: 'highlight', c: r.f.highlight });
      // A footnote on the first character of its piece (a collaborator's text typed right after it may share
      // its attribute in the shared document – the footnote stays on its own character).
      if (r.f.fn) out.push({ s: at, e: inPair(r.t, 1) ? at + 2 : at + 1, k: 'footnote', n: r.f.fn });
    }
    at = e;
  }
  return tidy(out, at);
}

/**
 * Three-way merge of the formatting of one text (all three already fitted to it): per character and kind, the
 * local side's where it changed it against the base, else the remote side's.
 */
export function mergeSpans(base: readonly Span[], local: readonly Span[], remote: readonly Span[], text: string): Span[] {
  const sides = [base, local, remote].map((spans) => tidy(spans, text.length));
  if (sides.every((spans) => !spans.length)) return [];
  // By pieces in which no side's format changes (#756: a character at a time took long in a long text).
  const cuts = new Set<number>([0, text.length]);
  for (const spans of sides) for (const m of spans) cuts.add(m.s).add(m.e);
  const at = [...cuts].sort((x, y) => x - y);
  const runs: Run[] = [];
  for (let i = 0; i < at.length - 1; i++) {
    const [b, l, r] = sides.map((spans) => formatAt(spans, at[i]));
    const f: Format = {};
    for (const k of STYLE_KINDS) if (!!l[k] !== !!b[k] ? l[k] : r[k]) f[k] = true;
    const h = (l.highlight ?? '') !== (b.highlight ?? '') ? l.highlight : r.highlight;
    if (h) f.highlight = h;
    // A footnote (#359): the side that added, removed or edited it wins (both: the local one).
    const n = !sameNote(l.fn, b.fn) ? l.fn : r.fn;
    if (n) f.fn = n;
    runs.push({ t: text.slice(at[i], at[i + 1]), f });
  }
  return fromRuns(runs);
}

/** Whether a text has any style or highlight. */
export const hasFormat = (f: Format): boolean => STYLE_KINDS.some((k) => f[k]) || !!f.highlight;

// ------------------------------------------------------------------ the marks of a script (Project.textMarks)

/** The project's marks by element. */
export function groupMarks(list: readonly TextMark[] | undefined): Map<string, Span[]> {
  const out = new Map<string, Span[]>();
  for (const m of list ?? []) {
    const s: Span = m.kind === 'highlight' ? { s: m.start, e: m.end, k: m.kind, c: m.color } : m.kind === 'footnote' ? { s: m.start, e: m.end, k: m.kind, n: m.note } : { s: m.start, e: m.end, k: m.kind };
    const l = out.get(m.blockId);
    if (l) l.push(s);
    else out.set(m.blockId, [s]);
  }
  return out;
}

/** The project's marks of the elements in `order` (with the text of each, to keep them inside it). */
export function flatMarks(by: ReadonlyMap<string, readonly Span[]>, blocks: readonly { id: string; text: string }[]): TextMark[] {
  const out: TextMark[] = [];
  for (const b of blocks) {
    const spans = by.get(b.id);
    if (!spans?.length) continue;
    for (const m of tidy(spans, b.text.length)) out.push(m.k === 'highlight' ? { blockId: b.id, start: m.s, end: m.e, kind: m.k, color: m.c } : m.k === 'footnote' ? { blockId: b.id, start: m.s, end: m.e, kind: m.k, note: m.n } : { blockId: b.id, start: m.s, end: m.e, kind: m.k });
  }
  return out;
}

/**
 * The marks of a file / the shared document as this app keeps them: only of existing elements and inside their
 * text, known kinds and colours, within the limits; none = undefined (the section isn't written).
 */
export function cleanTextMarks(raw: unknown, blocks: readonly { id: string; text: string }[]): TextMark[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const texts = new Map(blocks.map((b) => [b.id, b.text]));
  const by = new Map<string, Span[]>();
  const seenNotes = new Set<string>();
  let n = 0;
  for (const x of raw) {
    if (n >= MARK_LIMITS.total) break;
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    const id = typeof r.blockId === 'string' ? r.blockId : '';
    const text = texts.get(id);
    if (text === undefined || !isKind(r.kind)) continue;
    const s = r.start;
    const e = r.end;
    if (typeof s !== 'number' || typeof e !== 'number' || !Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s || s >= text.length) continue;
    if (r.kind === 'highlight' && !isHlColor(r.color)) continue;
    const note = r.kind === 'footnote' ? cleanFootNote(r.note) : null;
    if (r.kind === 'footnote' && !note) continue;
    // One id = one footnote: a second one with an id already seen (two copies of a paragraph kept by a merge)
    // gets its own id – the same on every device (from where it is), never dropped.
    if (note && seenNotes.has(note.id)) note.id = noteIdFor(note.id, `${id}:${s}`, seenNotes);
    const list = by.get(id) ?? [];
    if (list.length >= MARK_LIMITS.perText) continue;
    if (note) seenNotes.add(note.id);
    list.push(r.kind === 'highlight' ? { s, e: Math.min(e, text.length), k: r.kind, c: r.color as HlColor } : note ? { s, e: Math.min(e, text.length), k: 'footnote', n: note } : { s, e: Math.min(e, text.length), k: r.kind as MarkKind });
    by.set(id, list);
    n++;
  }
  const out = flatMarks(by, blocks);
  return out.length ? out : undefined;
}

// ------------------------------------------------------------------ marks carried with copies of text (#359)

/**
 * The spans of a text as kept with a copy of it (a stashed paragraph, an alternate – #359): known kinds and
 * colours, valid footnotes, inside the text, within the limit of one text; none = [].
 */
export function cleanSpans(raw: unknown, len: number): Span[] {
  if (!Array.isArray(raw) || !len) return [];
  const out: Span[] = [];
  for (const x of raw.slice(0, MARK_LIMITS.perText)) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    const s = r.s;
    const e = r.e;
    if (!isKind(r.k) || typeof s !== 'number' || typeof e !== 'number' || !Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s || s >= len) continue;
    if (r.k === 'highlight') {
      if (isHlColor(r.c)) out.push({ s, e, k: 'highlight', c: r.c });
    } else if (r.k === 'footnote') {
      const n = cleanFootNote(r.n);
      if (n) out.push({ s, e, k: 'footnote', n });
    } else out.push({ s, e, k: r.k });
  }
  return tidy(out, len);
}

/** The spans written with a copy of a text: plain objects, only the fields of their kind (stable to compare). */
export function spansRecord(spans: readonly Span[] | undefined, len: number): Span[] | undefined {
  const t = tidy(spans ?? [], len);
  if (!t.length) return undefined;
  return t.map((m) => (m.k === 'highlight' ? { s: m.s, e: m.e, k: m.k, c: m.c } : m.k === 'footnote' ? { s: m.s, e: m.e, k: m.k, n: { id: m.n!.id, text: m.n!.text } } : { s: m.s, e: m.e, k: m.k }));
}

/** The ids of the footnotes of spans. */
export const noteIds = (spans: Iterable<readonly Span[]>): Set<string> => {
  const out = new Set<string>();
  for (const l of spans) for (const m of l) if (m.k === 'footnote' && m.n) out.add(m.n.id);
  return out;
};

/** A new id of a footnote from its old one and where it goes (`salt`) – the same on every device. */
export function noteIdFor(id: string, salt: string, used: ReadonlySet<string>): string {
  let out = `${id.slice(0, 48)}-${textHash(`${salt}:${id}`)}`;
  for (let k = 2; used.has(out); k++) out = `${id.slice(0, 40)}-${textHash(`${salt}:${id}:${k}`)}`;
  return out;
}

/**
 * Footnotes whose id is `used` already (a copy of text going where its original is) get new ids – one id = one
 * footnote – from where they go (`salt`, e.g. the paragraph's id: two devices putting back one copy give it
 * the same ids); every id is added to `used`.
 */
export function renewNotes(spans: readonly Span[], used: Set<string>, salt: string): Span[] {
  return spans.map((m) => {
    if (m.k !== 'footnote' || !m.n) return m;
    const id = used.has(m.n.id) ? noteIdFor(m.n.id, `${salt}:${m.s}`, used) : m.n.id;
    used.add(id);
    return id === m.n.id ? m : { ...m, n: { id, text: m.n.text } };
  });
}

/** Where a merge put conflict markers into a text (no mark goes into one). */
export interface Stretch {
  start: number;
  end: number;
}

/**
 * Footnotes of `from` (over `fromText`) that `spans` (over `text`, made from them by a merge or a rebase) lost –
 * put back, never silently dropped (#359): on their character where the words before it are found in `text`
 * outside the `markers`; found only inside a marker (the text around it is in a conflict): on the last
 * character before that marker (the end of the stretch it belongs to). Not found at all: on the last character
 * of the text only with `last` (else its text was deleted – it goes with it). `skip`: ids not to put back (there
 * elsewhere, or removed on purpose); every id put back is added to it.
 */
export function keepNotes(spans: readonly Span[], from: readonly Span[], fromText: string, text: string, skip: Set<string>, opts: { markers?: readonly Stretch[]; last?: boolean } = {}): Span[] {
  const have = noteIds([spans]);
  const lost = from.filter((m) => m.k === 'footnote' && m.n && !have.has(m.n.id) && !skip.has(m.n.id));
  if (!lost.length) return [...spans];
  const markers = opts.markers ?? [];
  const inMarker = (i: number) => markers.find((k) => i >= k.start && i < k.end);
  const taken = new Set(spans.filter((m) => m.k === 'footnote').map((m) => m.s));
  const ok = (i: number) => i >= 0 && i < text.length && !taken.has(i) && !inMarker(i) && !/[\s\ud800-\udbff]/.test(text[i]);
  const before = (i: number) => {
    for (let j = i - 1; j >= 0; j--) if (ok(j)) return j;
    for (let j = i; j < text.length; j++) if (ok(j)) return j;
    return -1;
  };
  const out = [...spans];
  for (const m of lost) {
    // Its character with up to 7 before it; not found (the word before it changed): its own word.
    const wide = fromText.slice(Math.max(0, m.s - 7), m.s + 1);
    const word = /\S*$/.exec(fromText.slice(0, m.s + 1))?.[0] ?? '';
    let at = -1;
    let stretch = -1;
    for (const ctx of [wide, word.length >= 3 && word !== wide ? word : '']) {
      if (!ctx.trim() || at >= 0) continue;
      for (let i = text.indexOf(ctx); i >= 0 && at < 0; i = text.indexOf(ctx, i + 1)) {
        const c = i + ctx.length - 1;
        const j = /[\ud800-\udbff]/.test(text[c]) && /[\udc00-\udfff]/.test(text[c + 1] ?? '') ? c + 1 : c; // after a whole emoji
        const k = inMarker(j);
        if (!k && ok(j)) at = j;
        else if (k && stretch < 0) stretch = k.start;
      }
    }
    if (at < 0 && stretch >= 0) at = before(stretch);
    if (at < 0 && opts.last) at = before(text.length);
    if (at < 0) continue;
    taken.add(at);
    skip.add(m.n!.id);
    out.push({ s: at, e: at + 1, k: 'footnote', n: m.n });
  }
  return tidy(out, text.length);
}
