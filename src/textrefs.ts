/**
 * Marks written in a plain text field (#286, D-194): citations of a research source in the description of a
 * Beat Board card and of a Bible entry (and so in the treatment, which shows the cards' text). Pure logic
 * (no DOM), testable in Node.
 *
 * A citation is plain text of the field: `[@Novák, 2020|lz8k2m4a]` or with a place in the source
 * `[@Novák, 2020|lz8k2m4a, s. 12]`. Only the code after the bar counts – the stable id of the source
 * (`Reference.id`); the hint before it is written when the citation is inserted so the field reads well
 * while typing, and is never used for anything else (a renamed source keeps the old hint; labels, exports
 * and the clipboard are made from the source as it is now). Nothing new is stored: the mark lives and
 * syncs with the text it is in, merges as one piece (mergetext.ts) and never rewrites other records.
 *
 * Anything that does not match the grammar exactly (a broken or forged mark) stays plain text. A mark whose
 * source is not in the project (deleted, or pasted from another project) shows as „Smazaný zdroj“ and is
 * left out of exports, which report how many.
 */
import { bibliography, bibliographyTitle, plain, type Run } from './citations';
import { citeOf, citeStyleOf, entryOf, fold, lettersOf, refById, researchOf } from './research';
import { CITE_HINT_MAX, CITE_ID_SRC, citeTokenRe } from './citemark';
import { LOCATOR_MAX, type Project, type Reference } from './types';

const ID_RE = new RegExp(`^${CITE_ID_SRC}$`);
export { CITE_HINT_MAX, citeTokenRe };

export interface TextCite {
  /** Offsets of the whole mark in the text (UTF-16, as `String.slice`). */
  start: number;
  end: number;
  /** The hint as written (never used to find the source). */
  hint: string;
  /** The source's id. */
  ref: string;
  /** The place in the source („12“, „kap. 3“), absent = none. */
  locator?: string;
}

/** The citation marks of a text, in order. */
export function textCites(text: string): TextCite[] {
  if (typeof text !== 'string' || !text.includes('[@')) return [];
  const out: TextCite[] = [];
  for (const m of text.matchAll(citeTokenRe())) {
    const loc = m[3]?.trim();
    out.push({ start: m.index!, end: m.index! + m[0].length, hint: m[1], ref: m[2], ...(loc ? { locator: loc } : {}) });
  }
  return out;
}

/** The mark the caret is in or touches (`|[@…]` and `[@…]|` count). */
export function citeAt(text: string, caret: number): TextCite | null {
  return textCites(text).find((c) => caret >= c.start && caret <= c.end) ?? null;
}

/** A text made safe for a hint or a place: no bar, bracket or line break, single spaces, at most `max` code points. */
function clean(s: string, max: number): string {
  return Array.from(s.replace(/[|[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim())
    .slice(0, max)
    .join('')
    .trim();
}

/** The hint of a source in the project's style: the citation without brackets and place („Novák, 2020“). */
export function citeHint(p: Pick<Project, 'research'>, r: Reference, letters = lettersOf(p)): string {
  const t = citeOf(p, r, undefined, letters).replace(/^\(|\)$/g, '');
  return clean(t, CITE_HINT_MAX) || 'zdroj';
}

/** The mark citing `r` (null: an id a mark cannot hold – never the app's own ids). */
export function citeMark(p: Pick<Project, 'research'>, r: Reference, locator?: string, letters = lettersOf(p)): string | null {
  if (!ID_RE.test(r.id)) return null;
  const loc = clean(locator ?? '', LOCATOR_MAX);
  return `[@${citeHint(p, r, letters)}|${r.id}${loc ? `, ${loc}` : ''}]`;
}

/** A mark's place in the source changed (or removed) – the hint and source stay. */
export function withLocator(c: TextCite, locator: string): string {
  const loc = clean(locator, LOCATOR_MAX);
  return `[@${c.hint}|${c.ref}${loc ? `, ${loc}` : ''}]`;
}

// ------------------------------------------------------------------ showing and exporting

/** A piece of a text: plain text, or a citation with what it shows. */
export type CitePiece = { t: string } | { cite: TextCite; ref: Reference | null; label: string };

/** Shown for a mark whose source is not in the project. */
export const GONE_LABEL = 'Smazaný zdroj';

/**
 * A text cut into plain text and citations (for labels in the page and for exports): a citation's label is
 * the citation in the project's style made from the source as it is now; a missing source = GONE_LABEL.
 */
export function citePieces(p: Pick<Project, 'research'>, text: string, letters?: Map<string, string>): CitePiece[] {
  const cites = textCites(text);
  if (!cites.length) return text ? [{ t: text }] : [];
  const refs = researchOf(p).refs;
  const byId = new Map(refs.map((r) => [r.id, r]));
  const lt = letters ?? lettersOf(p);
  const out: CitePiece[] = [];
  let at = 0;
  for (const c of cites) {
    if (c.start > at) out.push({ t: text.slice(at, c.start) });
    const ref = byId.get(c.ref) ?? null;
    out.push({ cite: c, ref, label: ref ? citeOf(p, ref, c.locator, lt) : GONE_LABEL });
    at = c.end;
  }
  if (at < text.length) out.push({ t: text.slice(at) });
  return out;
}

export interface PlainCites {
  /** The text with each citation written out in the project's style; a missing source's mark left out. */
  text: string;
  /** Ids of the sources cited (present ones), in the order of their first citation. */
  refs: string[];
  /** How many marks lead to a source not in the project (left out). */
  missing: number;
}

/**
 * A text as it reads outside the app (exports, the clipboard, a scene's synopsis, searching): citations as
 * „(Novák, 2020, s. 12)“ from the source as it is now; a mark of a missing source is dropped together with
 * one space before it (so „slovo [@…].“ reads „slovo.“).
 */
export function plainCites(p: Pick<Project, 'research'>, text: string, letters?: Map<string, string>): PlainCites {
  const pieces = citePieces(p, text, letters);
  const refs: string[] = [];
  let missing = 0;
  let out = '';
  for (const x of pieces) {
    if ('t' in x) out += x.t;
    else if (x.ref) {
      out += x.label;
      if (!refs.includes(x.ref.id)) refs.push(x.ref.id);
    } else {
      missing++;
      out = out.replace(/[ \t]$/, '');
    }
  }
  return { text: out, refs, missing };
}

/** The tooltip of a missing source's citation. */
export const GONE_TIP = 'Zdroj v Rešerši není – byl smazán nebo citace pochází z jiného projektu.';

/** The tooltip of a citation: the source's entry in the bibliography (or why it is missing). */
export function citeTip(p: Pick<Project, 'research'>, c: Pick<TextCite, 'ref'>): string {
  const r = refById(p, c.ref);
  return r ? plain(entryOf(p, r)) : GONE_TIP;
}

/**
 * Appends `text` to `el` with its citations as labels (`.tcite`, a missing source `.tcite.gone`) – text
 * nodes only, never HTML (a source's fields may come from an import). Returns whether there was any.
 */
export function appendCited(el: HTMLElement, p: Pick<Project, 'research'>, text: string): boolean {
  if (!text.includes('[@')) {
    el.append(text);
    return false;
  }
  let any = false;
  for (const x of citePieces(p, text)) {
    if ('t' in x) el.append(x.t);
    else {
      any = true;
      const s = document.createElement('span');
      s.className = x.ref ? 'tcite' : 'tcite gone';
      s.textContent = x.label;
      s.title = citeTip(p, x.cite);
      el.append(s);
    }
  }
  return any;
}

/** An element `<tag class=cls>` of a text with its citations as labels. */
export function citedEl<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, p: Pick<Project, 'research'>, text: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  appendCited(e, p, text);
  return e;
}

/** Only the readable text (`plainCites(…).text`). */
export const plainCiteText = (p: Pick<Project, 'research'>, text: string, letters?: Map<string, string>): string =>
  text.includes('[@') ? plainCites(p, text, letters).text : text;

/** Collects the sources cited across several texts of one export, in the order of first citation. */
export class CiteCollector {
  readonly refs: string[] = [];
  missing = 0;
  private letters: Map<string, string>;
  constructor(private p: Pick<Project, 'research'>) {
    this.letters = lettersOf(p);
  }
  /** The text as it reads in the export (and its citations counted). */
  text(text: string): string {
    if (!text.includes('[@')) return text;
    const r = plainCites(this.p, text, this.letters);
    for (const id of r.refs) if (!this.refs.includes(id)) this.refs.push(id);
    this.missing += r.missing;
    return r.text;
  }
  /** The list of sources for the export's end (null = nothing cited). */
  sources(): CitedSources | null {
    return citedSources(this.p, this.refs);
  }
}

export interface CitedSources {
  /** The heading in the style's language („Seznam zdrojů“, „References“ …). */
  title: string;
  /** The entries in the style's order. */
  entries: Run[][];
}

/** The list of the given sources in the project's style (null = none of them is in the project). */
export function citedSources(p: Pick<Project, 'research'>, ids: readonly string[]): CitedSources | null {
  const want = new Set(ids);
  const refs = researchOf(p).refs.filter((r) => want.has(r.id));
  if (!refs.length) return null;
  const style = citeStyleOf(p);
  return { title: bibliographyTitle(style), entries: bibliography(refs, style, lettersOf(p)) };
}

/** What an export says about citations of missing sources it left out (empty = none). */
export const missingNotice = (n: number): string =>
  !n ? '' : n === 1 ? '1 citace vede na smazaný zdroj – v exportu chybí.' : `${n} ${n < 5 ? 'citace vedou' : 'citací vede'} na smazaný zdroj – v exportu chybí.`;

// ------------------------------------------------------------------ where sources are cited

export interface TextCiteUsage {
  /** Cards whose description cites the source. */
  beats: string[];
  /** Bible entries whose description cites it. */
  entities: string[];
  /** All the marks citing it. */
  count: number;
}

/** Where the descriptions of cards and Bible entries cite source `id`. */
export function textCiteUsage(p: Pick<Project, 'beatBoard' | 'bible'>, id: string): TextCiteUsage {
  const out: TextCiteUsage = { beats: [], entities: [], count: 0 };
  const scan = (text: string, list: string[], owner: string) => {
    const n = textCites(text).filter((c) => c.ref === id).length;
    if (n) {
      list.push(owner);
      out.count += n;
    }
  };
  for (const b of p.beatBoard?.beats ?? []) scan(b.text ?? '', out.beats, b.id);
  for (const e of p.bible?.entities ?? []) scan(e.description ?? '', out.entities, e.id);
  return out;
}

/** Number of citation marks of every source in cards and the Bible (for the list of sources). */
export function textCiteCounts(p: Pick<Project, 'beatBoard' | 'bible'>): Map<string, number> {
  const out = new Map<string, number>();
  const add = (text: string) => {
    for (const c of textCites(text)) out.set(c.ref, (out.get(c.ref) ?? 0) + 1);
  };
  for (const b of p.beatBoard?.beats ?? []) add(b.text ?? '');
  for (const e of p.bible?.entities ?? []) add(e.description ?? '');
  return out;
}

// ------------------------------------------------------------------ writing

/**
 * An unfinished `[@` before the caret on its line (the suggestion of sources is open): where it starts and
 * what is typed after it; null when there is none, it is closed, or the caret is inside a written mark.
 */
export function openCite(text: string, caret: number): { start: number; query: string } | null {
  const lineStart = text.lastIndexOf('\n', caret - 1) + 1;
  const before = text.slice(lineStart, caret);
  const i = before.lastIndexOf('[@');
  if (i < 0) return null;
  const query = before.slice(i + 2);
  if (/[|[\]]/.test(query) || Array.from(query).length > CITE_HINT_MAX) return null;
  if (citeAt(text, caret)) return null;
  return { start: lineStart + i, query };
}

/**
 * The text with mark `mark` written: in place of an unfinished `[@query` (and a `]` right after the caret),
 * else at the caret, or after a selection [caret, selEnd) – the cited text stays. A space is put before the
 * mark when it would touch a word. The caret goes after the mark.
 */
export function insertCite(text: string, mark: string, caret: number, opts: { open?: { start: number } | null; selEnd?: number } = {}): { text: string; caret: number } {
  let from = caret;
  let to = caret;
  if (opts.open) {
    from = opts.open.start;
    to = text.startsWith(']', caret) ? caret + 1 : caret;
  } else if (opts.selEnd !== undefined && opts.selEnd > caret) {
    from = to = opts.selEnd;
  }
  // Never inside another mark: after it.
  const inside = textCites(text).find((c) => from > c.start && from < c.end);
  if (inside) from = to = inside.end;
  const pad = from > 0 && /[\p{L}\p{N}.,;:!?)\]"“”»]/u.test(text[from - 1]) ? ' ' : '';
  const put = pad + mark;
  return { text: text.slice(0, from) + put + text.slice(to), caret: from + put.length };
}

/** The text with the mark at [c.start, c.end) removed (and one space before it, when it leaves two). */
export function removeCite(text: string, c: Pick<TextCite, 'start' | 'end'>): string {
  let s = c.start;
  if (s > 0 && text[s - 1] === ' ' && (c.end >= text.length || /[\s.,;:!?)]/.test(text[c.end]))) s--;
  return text.slice(0, s) + text.slice(c.end);
}

/** The mark at [c.start, c.end) replaced by `mark` (edited citation). */
export const replaceCite = (text: string, c: Pick<TextCite, 'start' | 'end'>, mark: string): string => text.slice(0, c.start) + mark + text.slice(c.end);

/**
 * At most `max` code points of a text, never ending inside a citation mark (a mark that would be cut is left
 * out whole) – for short previews of a card.
 */
export function cutText(text: string, max: number): string {
  const cps = Array.from(text);
  if (cps.length <= max) return text;
  let end = cps.slice(0, max).join('').length;
  const cut = textCites(text).find((c) => end > c.start && end < c.end);
  if (cut) end = cut.start;
  return text.slice(0, end);
}

/** Sources the `[@` suggestion offers for the typed text (author, title, year; no diacritics, any case). */
export function suggestRefs(p: Pick<Project, 'research'>, query: string, limit = 8): Reference[] {
  const q = fold(query.trim());
  const refs = researchOf(p).refs.filter((r) => ID_RE.test(r.id));
  if (!q) return refs.slice(0, limit);
  const hay = (r: Reference) => fold([...r.authors, ...(r.editors ?? [])].map((n) => [n.family, n.given, n.literal].filter(Boolean).join(' ')).join(' ') + ' ' + r.title + ' ' + (r.year ?? ''));
  const starts: Reference[] = [];
  const has: Reference[] = [];
  for (const r of refs) {
    const h = hay(r);
    if (h.startsWith(q) || h.includes(` ${q}`)) starts.push(r);
    else if (h.includes(q)) has.push(r);
  }
  return [...starts, ...has].slice(0, limit);
}
