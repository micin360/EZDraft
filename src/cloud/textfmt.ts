/**
 * Text formatting in the shared document (#353, D-175): the marks of a script element live as formatting
 * attributes of its shared text (`Y.Text`) – `b`, `i`, `u`, `s` (true) and `hl` (a highlight colour id) – so
 * they move with every collaborator's typing exactly as the text does. The project keeps them beside the text
 * (`Project.textMarks`); these helpers translate between the two. A footnote's mark is an attribute too, but only
 * with its id – what and where it is lives in records (#596, noterecords.ts).
 *
 * A collaborator's attributes are never trusted: only `true` and the palette's colour ids count, anything else
 * (other keys, other values, embeds) is no formatting – and validation (`cleanTextMarks`) still follows.
 */
import * as Y from 'yjs';
import { cleanFootNote, diffText, Format, fromRuns, HlColor, isHlColor, Run, Span, StyleKind, STYLE_KINDS, tidy, toRuns, wholeRuns } from '../textmarks';
import { inPair } from '../textdiff';
import { charIds, charKey, type CharId, charRuns, convertNotes, FN_ATTR, type NoteContext, type NoteIndex, notesIn, placeNote, removeNote } from './noterecords';

/** The attribute of each style. */
export const FMT_ATTR: Readonly<Record<StyleKind, string>> = { bold: 'b', italic: 'i', underline: 'u', strike: 's' };
export const HL_ATTR = 'hl';
type Key = StyleKind | 'highlight';
const KEYS: readonly Key[] = [...STYLE_KINDS, 'highlight'];
const attrOf = (k: Key) => (k === 'highlight' ? HL_ATTR : FMT_ATTR[k]);

/**
 * The attributes of a format (explicit: an insert with them takes nothing over from the text before it). Without a
 * footnote: that one is written by `pushFormat` / `placeNotes`, with its records.
 */
export function fmtAttrs(f: Format): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of STYLE_KINDS) if (f[k]) out[FMT_ATTR[k]] = true;
  if (f.highlight) out[HL_ATTR] = f.highlight;
  return out;
}

/** The format of a piece of shared text from its attributes (only valid values count; a footnote: as a document before its records has it). */
export function attrsFormat(a: unknown): Format {
  const f: Format = {};
  if (!a || typeof a !== 'object') return f;
  const o = a as Record<string, unknown>;
  for (const k of STYLE_KINDS) if (o[FMT_ATTR[k]] === true) f[k] = true;
  if (isHlColor(o[HL_ATTR])) f.highlight = o[HL_ATTR] as HlColor;
  const n = cleanFootNote(o[FN_ATTR]);
  if (n) f.fn = n;
  return f;
}

/**
 * A new shared text with its formatting (none: exactly as before formatting existed); footnotes: `placeNotes` once it is
 * in the document. The whole text first, then its formatting: that way its characters are one run of ids (`editsSince`).
 */
export function newText(text: string, spans?: readonly Span[]): Y.Text {
  const yt = new Y.Text(text);
  const own = spans?.filter((m) => m.k !== 'footnote') ?? [];
  const marks: { key: string; value: unknown; s: number; e: number }[] = [];
  let at = 0;
  for (const r of own.length ? wholeRuns(text, own) : []) {
    for (const [key, value] of Object.entries(fmtAttrs(r.f))) {
      const last = marks.find((m) => m.key === key && m.value === value && m.e === at);
      if (last) last.e += r.t.length;
      else marks.push({ key, value, s: at, e: at + r.t.length });
    }
    at += r.t.length;
  }
  for (const m of marks) yt.format(m.s, m.e - m.s, { [m.key]: m.value });
  return yt;
}

/** Inserts `text` at `at` with its own formatting (`spans` relative to it) – never the neighbour's; no footnotes (`pushFormat`). */
export function insertRuns(yt: Y.Text, at: number, text: string, spans: readonly Span[]) {
  convertNotes(yt);
  let p = at;
  for (const r of wholeRuns(text, spans.filter((m) => m.k !== 'footnote'))) {
    yt.insert(p, r.t, fmtAttrs(r.f));
    p += r.t.length;
  }
}

/** The marks of a shared text (as its `toString()` positions; anything that isn't text is skipped). `index`: of the whole document. */
export function readSpans(yt: unknown, index?: NoteIndex): Span[] {
  if (!(yt instanceof Y.Text)) return [];
  const runs: Run[] = [];
  let len = 0;
  for (const op of yt.toDelta() as { insert?: unknown; attributes?: unknown }[]) {
    if (typeof op.insert !== 'string' || !op.insert) continue;
    const { fn: _fn, ...f } = attrsFormat(op.attributes);
    runs.push({ t: op.insert, f });
    len += op.insert.length;
  }
  return tidy([...fromRuns(runs), ...notesIn(yt, index).map((x): Span => ({ s: x.pos, e: x.pos + 1, k: 'footnote', n: x.n }))], len);
}

/** The footnotes of a text just put into the document (a new, moved or replaced element) written there. */
export function placeNotes(yt: unknown, spans: readonly Span[] | undefined, ctx: NoteContext = {}) {
  if (!(yt instanceof Y.Text) || !spans?.some((m) => m.k === 'footnote')) return;
  const ids = charIds(charRuns(yt));
  for (const m of spans) if (m.k === 'footnote' && m.n && ids[m.s]) placeNote(yt, m.n, ids[m.s], m.s, undefined, true, ctx);
}

/**
 * The footnotes changed by the local user (#359, #596) written by their id: a new or moved one with the character it
 * stands after, a changed text, a removed one as deleted for good. Unchanged ones stay as they are shared.
 */
function pushNotes(yt: Y.Text, base: readonly Span[], local: readonly Span[], at: (i: number) => number, chars: readonly CharId[] | undefined, ctx: NoteContext): boolean {
  const notes = (spans: readonly Span[]) => new Map(spans.filter((m) => m.k === 'footnote' && m.n).map((m) => [m.n!.id, { pos: m.s, n: m.n! }]));
  const was = notes(base);
  const now = notes(local);
  let shared: CharId[] | undefined;
  let wrote = false;
  for (const id of new Set([...was.keys(), ...now.keys()])) {
    const b = was.get(id);
    const l = now.get(id);
    if (!l) {
      if (removeNote(yt, b!.n, ctx)) wrote = true;
      continue;
    }
    const moved = !b || b.pos !== l.pos;
    if (!moved && b.n.text === l.n.text) continue; // not changed here
    let pos = -1;
    let c: CharId | null = null;
    if (moved) {
      pos = at(l.pos);
      shared ??= charIds(charRuns(yt));
      // Its character deleted by a collaborator meanwhile: kept at the place it had (or at the end when not known).
      c = pos >= 0 ? shared[pos] : chars?.[l.pos] ?? shared[Math.min(l.pos, shared.length - 1)] ?? null;
    }
    if (placeNote(yt, l.n, c, pos, b?.n, moved, ctx, pos >= 0 ? pos : l.pos)) wrote = true;
  }
  return wrote;
}

/**
 * A copy of an element's text met another copy of it with the same text (two devices put it back or moved it at
 * once – engine.dedupe, #457): the formatting and footnotes only the copy had go onto the kept text, so the
 * copy can go without losing any. A footnote whose id the kept text has already never twice.
 */
export function unionFormat(yt: Y.Text, kept: readonly Span[], copy: readonly Span[]): boolean {
  convertNotes(yt);
  const text = yt.toString();
  const k = perChar(text, kept);
  const c = perChar(text, copy);
  const ids = new Set(kept.filter((m) => m.k === 'footnote' && m.n).map((m) => m.n!.id));
  const chars = charIds(charRuns(yt));
  let wrote = false;
  for (let i = 0; i < text.length; i++) {
    const a: Record<string, unknown> = {};
    // The second half of an emoji has its style with the first one (never one half: Yjs would replace it).
    const second = i > 0 && /[\udc00-\udfff]/.test(text[i]) && /[\ud800-\udbff]/.test(text[i - 1]);
    if (!second) for (const s of STYLE_KINDS) if (c[i][s] && !k[i][s]) a[FMT_ATTR[s]] = true;
    if (!second && c[i].highlight && !k[i].highlight) a[HL_ATTR] = c[i].highlight;
    const n = c[i].fn;
    if (n && !k[i].fn && !ids.has(n.id)) {
      ids.add(n.id);
      if (placeNote(yt, n, chars[i], i, n, true, {})) wrote = true;
    }
    if (!Object.keys(a).length) continue;
    const pair = /[\ud800-\udbff]/.test(text[i]) && i + 1 < text.length;
    yt.format(i, pair ? 2 : 1, a);
    wrote = true;
  }
  return wrote;
}

/** The format of every character of `text`. */
function perChar(text: string, spans: readonly Span[]): Format[] {
  const out: Format[] = [];
  for (const r of toRuns(text, spans)) for (let i = 0; i < r.t.length; i++) out.push(r.f);
  // Both halves of an emoji have the style of the first one (#614): it is always written whole.
  for (let i = 1; i < out.length; i++) if (inPair(text, i)) out[i] = { ...out[i - 1], fn: out[i].fn };
  return out;
}

const valueOf = (f: Format, k: Key): true | HlColor | null => (k === 'highlight' ? f.highlight ?? null : f[k] ? true : null);

/**
 * Writes what the local user changed in the formatting (`base` -> `local`, both over the local `text`) into the
 * shared text – only those characters, so a collaborator's formatting elsewhere stays. Where a collaborator
 * changed the text meanwhile (shared != local text) each character is found by its id (`chars`, those of `text`);
 * without them their range is left alone and the rest mapped past it. Returns whether something was written.
 */
export function pushFormat(yt: Y.Text, base: readonly Span[], local: readonly Span[], text: string, chars?: readonly CharId[], ctx: NoteContext = {}): boolean {
  convertNotes(yt);
  const shared = yt.toString();
  const D = shared === text ? null : diffText(text, shared);
  const place = D && chars ? new Map(charIds(charRuns(yt)).map((c, i) => [charKey(c), i])) : null;
  const at = (i: number) => place ? (chars![i] ? place.get(charKey(chars![i])) ?? -1 : -1) : (!D || i < D.p ? i : i >= D.oldEnd ? i + (D.newEnd - D.oldEnd) : -1);
  const was = perChar(text, base);
  const now = perChar(text, local);
  let wrote = pushNotes(yt, base, local, at, chars, ctx);
  for (const k of KEYS) {
    let start = -1;
    let last = -1;
    let val: true | HlColor | null = null;
    const flush = () => {
      if (start < 0) return;
      // Taken away first: Yjs leaves a value that is only replaced (another highlight colour) behind the text, where
      // typing would open it again (#596).
      if (val !== null) yt.format(start, last + 1 - start, { [attrOf(k)]: null });
      yt.format(start, last + 1 - start, { [attrOf(k)]: val });
      wrote = true;
      start = -1;
    };
    for (let i = 0; i < text.length; i++) {
      const v = valueOf(now[i], k);
      const j = at(i);
      const differs = j >= 0 && v !== valueOf(was[i], k);
      if (!differs || (start >= 0 && (j !== last + 1 || v !== val))) flush();
      if (differs) {
        if (start < 0) {
          start = j;
          val = v;
        }
        last = j;
      }
    }
    flush();
  }
  return wrote;
}
