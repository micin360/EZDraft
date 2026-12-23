/**
 * Text formatting in the shared document (#353, D-175): the marks of a script element live as formatting
 * attributes of its shared text (`Y.Text`) – `b`, `i`, `u`, `s` (true) and `hl` (a highlight colour id) – so
 * they move with every collaborator's typing exactly as the text does. The project keeps them beside the text
 * (`Project.textMarks`); these helpers translate between the two.
 *
 * A collaborator's attributes are never trusted: only `true` and the palette's colour ids count, anything else
 * (other keys, other values, embeds) is no formatting – and validation (`cleanTextMarks`) still follows.
 */
import * as Y from 'yjs';
import { cleanFootNote, diffText, FootNote, Format, fromRuns, HlColor, isHlColor, Run, Span, StyleKind, STYLE_KINDS, tidy, toRuns } from '../textmarks';

/** The attribute of each style. */
export const FMT_ATTR: Readonly<Record<StyleKind, string>> = { bold: 'b', italic: 'i', underline: 'u', strike: 's' };
export const HL_ATTR = 'hl';
/** A footnote (#359, D-177): `{ id, text }` on the character its mark stands after. */
export const FN_ATTR = 'fn';
type Key = StyleKind | 'highlight' | 'footnote';
const KEYS: readonly Key[] = [...STYLE_KINDS, 'highlight', 'footnote'];
const attrOf = (k: Key) => (k === 'highlight' ? HL_ATTR : k === 'footnote' ? FN_ATTR : FMT_ATTR[k]);

/** The attributes of a format (explicit: an insert with them takes nothing over from the text before it). */
export function fmtAttrs(f: Format): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of STYLE_KINDS) if (f[k]) out[FMT_ATTR[k]] = true;
  if (f.highlight) out[HL_ATTR] = f.highlight;
  if (f.fn) out[FN_ATTR] = { id: f.fn.id, text: f.fn.text };
  return out;
}

/** The format of a piece of shared text from its attributes (only valid values count). */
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

/** A new shared text with its formatting (none: exactly as before formatting existed). */
export function newText(text: string, spans?: readonly Span[]): Y.Text {
  if (!spans?.length) return new Y.Text(text);
  const yt = new Y.Text();
  insertRuns(yt, 0, text, spans);
  return yt;
}

/** Inserts `text` at `at` with its own formatting (`spans` relative to it) – never the neighbour's. */
export function insertRuns(yt: Y.Text, at: number, text: string, spans: readonly Span[]) {
  let p = at;
  for (const r of toRuns(text, spans)) {
    yt.insert(p, r.t, fmtAttrs(r.f));
    p += r.t.length;
  }
}

/** The marks of a shared text (as its `toString()` positions; anything that isn't text is skipped). */
export function readSpans(yt: unknown): Span[] {
  if (!(yt instanceof Y.Text)) return [];
  const runs: Run[] = [];
  let len = 0;
  // One id = one footnote (#359): a footnote's attribute split into several pieces (text typed next to it at the
  // same time by two people) counts on its first piece only.
  const seen = new Set<string>();
  for (const op of yt.toDelta() as { insert?: unknown; attributes?: unknown }[]) {
    if (typeof op.insert !== 'string' || !op.insert) continue;
    const f = attrsFormat(op.attributes);
    if (f.fn && seen.has(f.fn.id)) delete f.fn;
    else if (f.fn) seen.add(f.fn.id);
    runs.push({ t: op.insert, f });
    len += op.insert.length;
  }
  return tidy(fromRuns(runs), len);
}

/**
 * The footnotes changed by the local user (#359) written by their id: each where its character is in the shared
 * text (where the text around it changed meanwhile: where the shared text has it), its attribute removed from any
 * other character still carrying it; a removed one from every character. Unchanged ones stay as they are shared.
 */
function pushNotes(yt: Y.Text, base: readonly Span[], local: readonly Span[], at: (i: number) => number): boolean {
  const notes = (spans: readonly Span[]) => new Map(spans.filter((m) => m.k === 'footnote' && m.n).map((m) => [m.n!.id, { pos: m.s, n: m.n! }]));
  const was = notes(base);
  const now = notes(local);
  if (!was.size && !now.size) return false;
  // Where the shared text has each footnote now (by id and by character).
  const shared = new Map<string, { pos: number; n: FootNote }[]>();
  const onChar = new Set<number>();
  let p = 0;
  for (const op of yt.toDelta() as { insert?: unknown; attributes?: unknown }[]) {
    const len = typeof op.insert === 'string' ? op.insert.length : 1;
    const n = typeof op.insert === 'string' ? attrsFormat(op.attributes).fn : undefined;
    if (n) {
      const l = shared.get(n.id) ?? [];
      for (let i = 0; i < len; i++) {
        l.push({ pos: p + i, n });
        onChar.add(p + i);
      }
      shared.set(n.id, l);
    }
    p += len;
  }
  let wrote = false;
  for (const id of new Set([...was.keys(), ...now.keys()])) {
    const b = was.get(id);
    const l = now.get(id);
    if (b && l && b.pos === l.pos && b.n.text === l.n.text) continue; // not changed here
    const there = shared.get(id) ?? [];
    let j = -1;
    if (l) {
      j = at(l.pos);
      if (j < 0) j = there[0]?.pos ?? -1;
      if (j >= 0 && !there.some((x) => x.pos === j && x.n.text === l.n.text)) {
        yt.format(j, 1, { [FN_ATTR]: { id, text: l.n.text } });
        wrote = true;
      }
    }
    for (const x of there) {
      if (x.pos === j) continue;
      yt.format(x.pos, 1, { [FN_ATTR]: null });
      wrote = true;
    }
    // Removed here, its id nowhere in the shared text: the project knew it renamed (one id = one footnote –
    // cleanTextMarks gave a second footnote with one id its own; #457). Its character's footnote goes.
    if (b && !l && !there.length) {
      const k = at(b.pos);
      if (k >= 0 && onChar.has(k)) {
        yt.format(k, 1, { [FN_ATTR]: null });
        wrote = true;
      }
    }
  }
  return wrote;
}

/**
 * A copy of an element's text met another copy of it with the same text (two devices put it back or moved it at
 * once – engine.dedupe, #457): the formatting and footnotes only the copy had go onto the kept text, so the
 * copy can go without losing any. A footnote whose id the kept text has already never twice.
 */
export function unionFormat(yt: Y.Text, kept: readonly Span[], copy: readonly Span[]): boolean {
  const text = yt.toString();
  const k = perChar(text, kept);
  const c = perChar(text, copy);
  const ids = new Set(kept.filter((m) => m.k === 'footnote' && m.n).map((m) => m.n!.id));
  let wrote = false;
  for (let i = 0; i < text.length; i++) {
    const a: Record<string, unknown> = {};
    for (const s of STYLE_KINDS) if (c[i][s] && !k[i][s]) a[FMT_ATTR[s]] = true;
    if (c[i].highlight && !k[i].highlight) a[HL_ATTR] = c[i].highlight;
    const n = c[i].fn;
    if (n && !k[i].fn && !ids.has(n.id)) {
      a[FN_ATTR] = { id: n.id, text: n.text };
      ids.add(n.id);
    }
    if (!Object.keys(a).length) continue;
    yt.format(i, 1, a);
    wrote = true;
  }
  return wrote;
}

/** The format of every character of `text`. */
function perChar(text: string, spans: readonly Span[]): Format[] {
  const out: Format[] = [];
  for (const r of toRuns(text, spans)) for (let i = 0; i < r.t.length; i++) out.push(r.f);
  return out;
}

const valueOf = (f: Format, k: Key): true | HlColor | FootNote | null => (k === 'highlight' ? f.highlight ?? null : k === 'footnote' ? f.fn ?? null : f[k] ? true : null);
/** Whether two values of a key are the same (a footnote by its id and text). */
const sameValue = (a: unknown, b: unknown): boolean =>
  a === b || (!!a && !!b && typeof a === 'object' && typeof b === 'object' && (a as FootNote).id === (b as FootNote).id && (a as FootNote).text === (b as FootNote).text);

/**
 * Writes what the local user changed in the formatting (`base` -> `local`, both over the local `text`) into the
 * shared text – only those characters, so a collaborator's formatting elsewhere stays. Where a collaborator
 * changed the text meanwhile (shared != local text) their range is left alone; the rest is mapped past it.
 * Returns whether something was written.
 */
export function pushFormat(yt: Y.Text, base: readonly Span[], local: readonly Span[], text: string): boolean {
  const shared = yt.toString();
  const D = shared === text ? null : diffText(text, shared);
  const at = (i: number) => (!D || i < D.p ? i : i >= D.oldEnd ? i + (D.newEnd - D.oldEnd) : -1);
  const was = perChar(text, base);
  const now = perChar(text, local);
  let wrote = pushNotes(yt, base, local, at);
  for (const k of KEYS) {
    if (k === 'footnote') continue;
    let start = -1;
    let last = -1;
    let val: true | HlColor | FootNote | null = null;
    const flush = () => {
      if (start < 0) return;
      yt.format(start, last + 1 - start, { [attrOf(k)]: val });
      wrote = true;
      start = -1;
    };
    for (let i = 0; i < text.length; i++) {
      const v = valueOf(now[i], k);
      const j = at(i);
      const differs = j >= 0 && !sameValue(v, valueOf(was[i], k));
      if (!differs || (start >= 0 && (j !== last + 1 || !sameValue(v, val)))) flush();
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
