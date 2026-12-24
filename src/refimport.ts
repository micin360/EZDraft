/**
 * Import of sources from a reference manager's export (#284, D-149) – no account, no tokens: a file the user
 * exported from Zotero (or Mendeley, EndNote …). Pure logic, testable in Node; no dependency, nothing is
 * ever evaluated and nothing from a file goes into the DOM as HTML (notes are turned into plain text here).
 *
 * Formats: CSL-JSON (.json), BibTeX / BibLaTeX (.bib), RIS (.ris), and Zotero's notes exported as Markdown
 * (.md). Quotations: Zotero writes highlights from PDFs as notes („Přidat poznámku z anotací“) – exported
 * with „Zahrnout poznámky“ they are RIS `N1` / BibTeX `annote` fields; each highlighted quotation becomes a
 * research note of its own (quote, page, comment).
 */
import { cleanReference, cleanResearchNote, RESEARCH_NOTES_MAX, RESEARCH_REFS_MAX, type Project, type RefName, type Reference, type ResearchNote } from './types';
import { cleanShortText } from './shorttext';
import { ensureResearch, fold, newNote, newRef } from './research';

/** A quotation found in an imported note. */
export interface ImportedQuote {
  quote: string;
  page?: string;
  /** The user's comment after the quotation / a note that is not a quotation. */
  text?: string;
  /** The citation as Zotero wrote it („Novák, 2020, p. 5“) – a Markdown note names its source only so. */
  cite?: string;
}
/** A source read from a file (no id yet) with its quotations. */
export interface ImportedRef {
  ref: Omit<Reference, 'id'>;
  quotes: ImportedQuote[];
}
export interface ParsedImport {
  refs: ImportedRef[];
  /** Quotations without a source (a Markdown note). */
  quotes: ImportedQuote[];
  /** Entries that could not be read („Záznam 3: …“). */
  errors: string[];
}
export type ImportFormat = 'csl' | 'bibtex' | 'ris' | 'md';

/** At most this big a file is read (10 MB). */
export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;

/** The format by the file's name, else by its content. */
export function detectFormat(name: string, text: string): ImportFormat | null {
  const ext = /\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (ext === 'json') return 'csl';
  if (ext === 'bib' || ext === 'bibtex') return 'bibtex';
  if (ext === 'ris') return 'ris';
  if (ext === 'md' || ext === 'markdown' || ext === 'txt') return /^\s*TY {2}- /m.test(text) ? 'ris' : 'md';
  const t = text.trimStart();
  if (t.startsWith('[') || t.startsWith('{')) return 'csl';
  if (/^@\w+\s*[{(]/m.test(t)) return 'bibtex';
  if (/^TY {2}- /m.test(t)) return 'ris';
  return null;
}

export function parseImport(text: string, format: ImportFormat): ParsedImport {
  // A BOM at the start is not part of the data.
  const t = text.replace(/^\uFEFF/, '');
  switch (format) {
    case 'csl':
      return parseCslJson(t);
    case 'bibtex':
      return parseBibtex(t);
    case 'ris':
      return parseRis(t);
    default:
      return { refs: [], quotes: parseNoteText(markdownToText(t)), errors: [] };
  }
}

// ------------------------------------------------------------------ notes → quotations

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', ldquo: '“', rdquo: '”', bdquo: '„', lsquo: '‘', rsquo: '’' };

/** HTML of a note as plain text: paragraphs on lines of their own, tags gone, entities decoded. Never parsed as DOM. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
      }
      return (Object.prototype.hasOwnProperty.call(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()] : m);
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Markdown of an exported note as plain text: links to their text, emphasis and headings marks gone. */
export function markdownToText(md: string): string {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/^>\s?/gm, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
    .trim();
}

/** The closing marks of each opening quotation mark (English, Czech, French, typewriter). */
const CLOSERS: Record<string, string> = { '“': '”“', '"': '"”“', '„': '“”"', '«': '»', '‚': '‘’', '‘': '’', "'": "'’" };
const CITE_RE = /^\s*(?:\(([^()]*(?:\([^()]*\)[^()]*)*)\))?\s*([\s\S]*)$/;

/**
 * A paragraph that is a quotation: its opening mark, the text up to the matching closing mark that is not
 * inside a word (an apostrophe – „author's“ – never ends it) nor closes a nested pair, then an optional citation in brackets and a comment.
 */
function quoteOf(para: string): { quote: string; cite?: string; rest: string } | null {
  const t = para.trimStart();
  const close = CLOSERS[t[0]];
  if (!close) return null;
  // Nested marks of the same kind („Řekl „ne“ a odešel.“) close their own pair first.
  const nests = !close.includes(t[0]);
  let depth = 0;
  for (let i = 1; i < t.length; i++) {
    if (nests && t[i] === t[0]) {
      depth++;
      continue;
    }
    if (!close.includes(t[i]) || /[\p{L}\p{N}]/u.test(t[i + 1] ?? '')) continue;
    if (depth > 0) {
      depth--;
      continue;
    }
    const m = CITE_RE.exec(t.slice(i + 1));
    if (!m) continue;
    return { quote: t.slice(1, i), ...(m[1] !== undefined ? { cite: m[1] } : {}), rest: m[2] };
  }
  return null;
}

/** The page in a citation as Zotero writes it („Novák, 2020, p. 5“, „s. 12–13“). */
export function pageOf(cite: string): string | undefined {
  let m = /(?:\bpp?\.|\bs\.|\bstr\.)\s*([\dIVXLCivxlc]+(?:\s*[-–]\s*[\dIVXLCivxlc]+)?)/.exec(cite);
  if (!m) {
    // A bare number after the last comma – unless it is the year itself („Novák, 2020“ has no page).
    m = /,\s*(\d+(?:\s*[-–]\s*\d+)?)\s*$/.exec(cite);
    if (m && /^\d{4}$/.test(m[1]) && (cite.match(/\b\d{4}\b/g) ?? []).length === 1) m = null;
  }
  return m ? m[1].replace(/\s*[-–]\s*/, '–') : undefined;
}

/** A whole date (with a time) in brackets, as Zotero writes under a note's heading – not „(1984)“ nor „(1914-1918)“. */
const DATE = String.raw`\(\d{1,4}[./-]\s?\d{1,2}[./-]\s?\d{1,4}(?:[\s,][\d\s.:,/-]*(?:[AP]M)?)?\)`;
const DATE_RE = new RegExp(`^${DATE}$`, 'i');
/** Only the heading itself: a sentence starting with „Poznámky“ is a note. */
const HEADING_RE = new RegExp(String.raw`^(?:extracted annotations|annotations|anotace|poznámky|notes)\s*(?::\s*)?(?:${DATE})?$`, 'i');

/**
 * Quotations in a note's text: every paragraph in quotation marks (with an optional citation in brackets
 * and a comment after it) is one; the other paragraphs together are one note without a quotation. A note's
 * heading („Annotations“, „Anotace“, a date) is left out.
 */
export function parseNoteText(text: string): ImportedQuote[] {
  const out: ImportedQuote[] = [];
  const rest: string[] = [];
  for (const raw of text.split(/\n\s*\n|\n/)) {
    const para = raw.trim();
    if (!para || HEADING_RE.test(para) || DATE_RE.test(para)) continue;
    const m = quoteOf(para);
    if (m && m.quote.trim()) {
      const q: ImportedQuote = { quote: m.quote.trim() };
      if (m.cite) {
        q.cite = m.cite.trim();
        const pg = pageOf(m.cite);
        if (pg) q.page = pg;
      }
      if (m.rest.trim()) q.text = m.rest.trim();
      out.push(q);
    } else rest.push(para);
  }
  if (rest.length) out.push({ quote: '', text: rest.join('\n\n') });
  return out;
}

// ------------------------------------------------------------------ CSL-JSON

const CSL_TYPES: Record<string, string> = {
  book: 'book',
  chapter: 'chapter',
  'article-journal': 'article-journal',
  'article-magazine': 'article-journal',
  article: 'article-journal',
  'paper-conference': 'chapter',
  'article-newspaper': 'article-newspaper',
  webpage: 'webpage',
  'post-weblog': 'webpage',
  post: 'webpage',
  thesis: 'thesis',
  report: 'report',
  motion_picture: 'film',
  broadcast: 'film',
  interview: 'interview',
};

const sv = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** A value some programs write as a list (`"ISBN": ["…"]`): its first text that is not empty. */
const one = (v: unknown): string => (Array.isArray(v) ? v.map(sv).find((x) => x.trim()) ?? '' : sv(v));

/** Names of CSL-JSON; also one name without its list and a name as a plain text („Novák, Jan“). */
function cslNames(v: unknown): RefName[] {
  return (Array.isArray(v) ? v : [v])
    .map((n): RefName | null => {
      if (typeof n === 'string') return textName(n);
      if (!n || typeof n !== 'object') return null;
      const o = n as Record<string, unknown>;
      const family = [sv(o['non-dropping-particle']), sv(o.family)].filter(Boolean).join(' ');
      const out: RefName = {};
      if (family) out.family = family;
      // „Jean de“ La Fontaine, „Martin Luther Jr.“ King – a source has no fields of their own for these.
      const given = [sv(o.given), sv(o['dropping-particle']), sv(o.suffix)].filter(Boolean).join(' ');
      if (given) out.given = given;
      if (sv(o.literal)) out.literal = sv(o.literal);
      return out.family || out.given || out.literal ? out : null;
    })
    .filter((x): x is RefName => !!x);
}

/** A CSL date as text: the year of `issued`, or a full date (YYYY-MM-DD) of `accessed`. */
function cslDate(v: unknown, full: boolean): string {
  if (Array.isArray(v)) return v.length ? cslDate(v[0], full) : '';
  if (!v || typeof v !== 'object') return full ? sv(v) : /\d{4}/.exec(sv(v))?.[0] ?? sv(v);
  const o = v as Record<string, unknown>;
  const dp = o['date-parts'];
  // [[2020, 5]], also without the outer list.
  const parts = Array.isArray(dp) ? ((Array.isArray(dp[0]) ? dp[0] : dp) as unknown[]).map(sv) : sv(dp) ? [sv(dp)] : [];
  if (parts.length && parts[0]) {
    if (!full) return parts[0];
    return parts.map((x, i) => (i ? x.padStart(2, '0') : x)).join('-');
  }
  const raw = sv(o.raw) || sv(o.literal);
  return full ? raw : /\d{4}/.exec(raw)?.[0] ?? raw;
}

/**
 * One CSL-JSON item as a source (also Zotero's `csljson` of an item, #285); null without a title and an author.
 * Its `id` is never read (Zotero's carries the account's number; a bare id of Mendeley / EndNote is no key).
 */
export function cslToRef(o: Record<string, unknown>): Omit<Reference, 'id'> | null {
  const ref: Omit<Reference, 'id'> = {
    type: CSL_TYPES[one(o.type)] ?? 'other',
    title: one(o.title),
    authors: [o.author, o.director, o.interviewer].map(cslNames).find((x) => x.length) ?? [],
  };
  const eds = cslNames(o.editor);
  if (eds.length) ref.editors = eds;
  const set = (k: keyof Omit<Reference, 'id' | 'type' | 'title' | 'authors' | 'editors' | 'zotero'>, v: string) => {
    if (v) ref[k] = v;
  };
  // Only a real citation key: a bare CSL `id` („1“, „ITEM-1“ from Mendeley / EndNote) would make unrelated
  // sources of two libraries „the same“ and an update overwrite one with the other.
  set('key', one(o['citation-key']));
  set('year', cslDate(o.issued, false));
  set('container', one(o['container-title']));
  set('publisher', one(o.publisher));
  set('place', one(o['publisher-place']) || one(o['event-place']));
  set('edition', one(o.edition));
  set('volume', one(o.volume));
  set('issue', one(o.issue));
  set('pages', one(o.page).replace(/\s*-+\s*/g, '–'));
  set('doi', one(o.DOI));
  set('url', one(o.URL));
  set('isbn', one(o.ISBN));
  set('accessed', cslDate(o.accessed, true));
  set('lang', one(o.language));
  return ref.title || ref.authors.length ? ref : null;
}

export function parseCslJson(text: string): ParsedImport {
  const out: ParsedImport = { refs: [], quotes: [], errors: [] };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    out.errors.push('Soubor není platný CSL-JSON.');
    return out;
  }
  const items = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items) ? (data as { items: unknown[] }).items : [data];
  items.forEach((it, i) => {
    if (!it || typeof it !== 'object') {
      out.errors.push(`Záznam ${i + 1}: není to položka.`);
      return;
    }
    const ref = cslToRef(it as Record<string, unknown>);
    if (!ref) {
      out.errors.push(`Záznam ${i + 1}: chybí název i autor.`);
      return;
    }
    const { note, annote } = it as Record<string, unknown>;
    const notes = [note, annote].flat().map(sv).filter((x) => x.trim());
    out.refs.push({ ref, quotes: notes.flatMap((x) => parseNoteText(/<[a-z][\s\S]*>/i.test(x) ? htmlToText(x) : x)) });
  });
  return out;
}

// ------------------------------------------------------------------ BibTeX

/** LaTeX accents and a few symbols as Unicode; the remaining braces and commands are dropped. */
export function latexToText(s: string): string {
  const ACC: Record<string, string> = { "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', '=': '\u0304', '.': '\u0307', v: '\u030C', u: '\u0306', H: '\u030B', c: '\u0327', k: '\u0328', r: '\u030A' };
  let t = s
    .replace(/\\([v'`^"~=.uHckr])\s*\{\\?([a-zA-Z])\}/g, (_, a: string, c: string) => (c + ACC[a]).normalize('NFC'))
    .replace(/\\(['`^"~=.])\\?([a-zA-Z])/g, (_, a: string, c: string) => (c + ACC[a]).normalize('NFC'))
    .replace(/\\([vuHckr])\s+([a-zA-Z])/g, (_, a: string, c: string) => (c + ACC[a]).normalize('NFC'))
    .replace(/\\ss\b\s?/g, 'ß')
    .replace(/\\(ae|AE|oe|OE|o|O|l|L|aa|AA)\b\s?/g, (_, x: string) => ({ ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', aa: 'å', AA: 'Å' })[x] ?? x)
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\\$/g, '$')
    .replace(/\\_/g, '_')
    .replace(/\\#/g, '#')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/``|''/g, '"')
    .replace(/\\(textit|textbf|emph|textsc|textrm|mkbibquote|enquote|url|href)\s*/g, '')
    .replace(/\\[a-zA-Z]+\s*/g, '');
  t = t.replace(/[{}]/g, '');
  return t.replace(/\s+/g, ' ').trim();
}

/** Where the brace opened at 0 closes (-1 = never). */
function closingBrace(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

/** The parts of one BibTeX name between its commas; a comma in braces belongs to the name („{King, Jr.}“). */
function nameParts(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}') depth--;
    else if (s[i] === ',' && depth <= 0) {
      parts.push(s.slice(from, i));
      from = i + 1;
    }
  }
  return [...parts, s.slice(from)];
}

/** A suffix of a name that no first name looks like (one letter – „V.“ – is an initial). */
const SUFFIX = '(?:jr|sr|jun|sen|junior|senior|ml|st|i{2,3}|iv|vi{1,3}|csc|drsc|ph\\.?\\s?d|mba)\\.?';
const isSuffix = (s: string) => new RegExp(`^${SUFFIX}$`, 'i').test(s);

/** A name of a source from its parts: the suffix goes after the first name, as from RIS and CSL-JSON (#615). */
function nameOf(last: string, first: string, suffix = ''): RefName {
  // „{King, Jr.}, Martin Luther“ – the suffix kept with the surname by braces.
  const m = new RegExp(`^(.*[^,\\s])\\s*,\\s*(${SUFFIX})$`, 'i').exec(last);
  const given = [first, suffix, m?.[2]].filter(Boolean).join(' ');
  return { family: m ? m[1] : last, ...(given ? { given } : {}) };
}

/**
 * Names of a BibTeX field („Novák, Jan and Petr Svoboda and {Česká televize}“). One name has three forms:
 * „First Last“, „Last, First“ and „Last, Suffix, First“ (#615).
 */
export function bibtexNames(raw: string): RefName[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  const words = raw.split(/(\s+and\s+|[{}])/i);
  for (const w of words) {
    if (w === '{') depth++;
    else if (w === '}') depth--;
    if (depth === 0 && /^\s+and\s+$/i.test(w)) {
      parts.push(cur);
      cur = '';
    } else cur += w;
  }
  parts.push(cur);
  return parts
    .map((p): RefName | null => {
      // `\,` is a thin space („J.\,K.“), not a comma between the parts.
      const s = p.replace(/\\,/g, ' ').trim();
      if (!s) return null;
      // A name in one pair of braces as a whole is an institution („{Česká televize}“) – not „{\\v C}apek, …“.
      if (s[0] === '{' && closingBrace(s) === s.length - 1) return { literal: latexToText(s) };
      const t = latexToText(s);
      if (/^others$/i.test(t)) return null;
      const [last, second, ...rest] = nameParts(s).map(latexToText);
      if (second !== undefined) {
        const third = rest.filter(Boolean).join(' ');
        // Some programs write „Last, First, Jr.“, as RIS does.
        return isSuffix(third) && !isSuffix(second) ? nameOf(last, second, third) : nameOf(last, third, second);
      }
      // „Martin Luther {King, Jr.}“, „Anna {van der Berg}“: the last word in braces is the whole surname.
      const at = [...s.matchAll(/\s(?=\{)/g)].find((m) => closingBrace(s.slice(m.index + 1)) === s.length - m.index - 2)?.index;
      if (at !== undefined) return nameOf(latexToText(s.slice(at)), latexToText(s.slice(0, at)));
      const w = t.split(/\s+/);
      return w.length === 1 ? { family: w[0] } : { family: w[w.length - 1], given: w.slice(0, -1).join(' ') };
    })
    .filter((x): x is RefName => !!x && !!(x.family || x.literal));
}

const BIB_TYPES: Record<string, string> = {
  book: 'book',
  mvbook: 'book',
  booklet: 'book',
  inbook: 'chapter',
  incollection: 'chapter',
  inproceedings: 'chapter',
  conference: 'chapter',
  article: 'article-journal',
  online: 'webpage',
  electronic: 'webpage',
  www: 'webpage',
  phdthesis: 'thesis',
  mastersthesis: 'thesis',
  thesis: 'thesis',
  techreport: 'report',
  report: 'report',
  movie: 'film',
  video: 'film',
};

/** One field value: {…} (nested), "…" or a bare word / number; `#` joins parts. Returns the value and the end. */
function bibValue(s: string, i: number, strings: Map<string, string>): { v: string; end: number } {
  let v = '';
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] === '{') {
      let depth = 0;
      const start = i;
      for (; i < s.length; i++) {
        if (s[i] === '\\') {
          i++;
          continue;
        }
        if (s[i] === '{') depth++;
        else if (s[i] === '}' && --depth === 0) break;
      }
      // Never closed: the rest of the file would become this value and the next entries silently go (G4).
      if (i >= s.length) throw new Error('neuzavřená složená závorka');
      v += s.slice(start + 1, i);
      i++;
    } else if (s[i] === '"') {
      let depth = 0;
      const start = ++i;
      for (; i < s.length; i++) {
        if (s[i] === '\\') {
          i++;
          continue;
        }
        if (s[i] === '{') depth++;
        else if (s[i] === '}') depth--;
        else if (s[i] === '"' && depth <= 0) break;
      }
      if (i >= s.length) throw new Error('neuzavřené uvozovky');
      v += s.slice(start, i);
      i++;
    } else {
      const m = /^[^\s,#})]+/.exec(s.slice(i, i + 200));
      const w = m ? m[0] : '';
      v += strings.get(w.toLowerCase()) ?? w;
      i += w.length;
    }
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] === '#') {
      i++;
      continue;
    }
    return { v, end: i };
  }
}

export function parseBibtex(text: string): ParsedImport {
  const out: ParsedImport = { refs: [], quotes: [], errors: [] };
  const strings = new Map<string, string>();
  const re = /@(\w+)\s*([{(])/g;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    const kind = m[1].toLowerCase();
    let i = re.lastIndex;
    if (kind === 'comment' || kind === 'preamble') continue;
    n++;
    try {
      if (kind === 'string') {
        const nm = /^\s*([\w-]+)\s*=\s*/.exec(text.slice(i, i + 200));
        if (nm) {
          const val = bibValue(text, i + nm[0].length, strings);
          strings.set(nm[1].toLowerCase(), val.v);
          re.lastIndex = val.end;
        }
        n--;
        continue;
      }
      const keyM = /^\s*([^,\s]*)\s*,/.exec(text.slice(i, i + 500));
      if (!keyM) throw new Error('chybí klíč');
      i += keyM[0].length;
      // Every value of a field: Zotero writes each note of a source as an `annote` of its own (#590).
      const f = new Map<string, string[]>();
      for (;;) {
        while (i < text.length && /[\s,]/.test(text[i])) i++;
        if (i >= text.length || text[i] === '}' || text[i] === ')') {
          i++;
          break;
        }
        const fm = /^([\w:.-]+)\s*=\s*/.exec(text.slice(i, i + 200));
        if (!fm) throw new Error('nečitelné pole');
        const val = bibValue(text, i + fm[0].length, strings);
        const name = fm[1].toLowerCase();
        const values = f.get(name);
        if (values) values.push(val.v);
        else f.set(name, [val.v]);
        i = val.end;
      }
      re.lastIndex = i;
      /** A field of one value: its first value that is not empty. */
      const first = (field: string) => f.get(field)?.find((x) => latexToText(x)) ?? '';
      const get = (...fields: string[]) => {
        for (const x of fields) {
          const v = first(x);
          if (v) return latexToText(v);
        }
        return '';
      };
      // Names of a field written more than once: all of them, one repeated in a later field once.
      const names = (field: string) => {
        const out: RefName[] = [];
        const had = new Set<string>();
        for (const v of f.get(field) ?? []) {
          const more = bibtexNames(v).filter((x) => !had.has(JSON.stringify(x)));
          for (const x of more) {
            had.add(JSON.stringify(x));
            out.push(x);
          }
        }
        return out;
      };
      const type = BIB_TYPES[kind] ?? (kind === 'misc' && f.has('url') ? 'webpage' : 'other');
      const ref: Omit<Reference, 'id'> = { type, title: get('title'), authors: names('author') };
      const eds = names('editor');
      if (eds.length) ref.editors = eds;
      const set = (k: keyof Omit<Reference, 'id' | 'type' | 'title' | 'authors' | 'editors' | 'zotero'>, v: string) => {
        if (v) ref[k] = v;
      };
      set('key', keyM[1]);
      set('year', get('year') || (/\d{4}/.exec(get('date'))?.[0] ?? ''));
      set('container', get('journal', 'journaltitle', 'booktitle', 'maintitle'));
      set('publisher', get('publisher', 'school', 'institution', 'organization'));
      set('place', get('address', 'location'));
      set('edition', get('edition'));
      set('volume', get('volume'));
      set('issue', get('number', 'issue'));
      set('pages', get('pages'));
      set('doi', get('doi'));
      set('url', first('url').trim());
      set('isbn', get('isbn'));
      set('accessed', get('urldate'));
      set('lang', get('language', 'langid'));
      if (!ref.title && !ref.authors.length) throw new Error('chybí název i autor');
      const notes = ['annote', 'annotation', 'note'].flatMap((x) => f.get(x) ?? []).filter((x) => x.trim());
      const quotes = notes.flatMap((x) => parseNoteText(/<[a-z][\s\S]*>/i.test(x) ? htmlToText(x) : latexToText(x.replace(/\n\s*\n/g, '\u0000')).replace(/\u0000/g, '\n\n')));
      out.refs.push({ ref, quotes });
    } catch (e) {
      out.errors.push(`Záznam ${n}: ${(e as Error).message}.`);
      // Go on after the next line starting with @.
      const next = text.indexOf('\n@', i);
      re.lastIndex = next < 0 ? text.length : next;
    }
  }
  if (!out.refs.length && !out.errors.length) out.errors.push('V souboru není žádný záznam BibTeX.');
  return out;
}

// ------------------------------------------------------------------ RIS

const RIS_TYPES: Record<string, string> = {
  BOOK: 'book',
  EBOOK: 'book',
  EDBOOK: 'book',
  CHAP: 'chapter',
  ECHAP: 'chapter',
  CONF: 'chapter',
  CPAPER: 'chapter',
  JOUR: 'article-journal',
  EJOUR: 'article-journal',
  MGZN: 'article-journal',
  NEWS: 'article-newspaper',
  ELEC: 'webpage',
  WEB: 'webpage',
  BLOG: 'webpage',
  THES: 'thesis',
  RPRT: 'report',
  MPCT: 'film',
  VIDEO: 'film',
  ADVS: 'film',
  PCOMM: 'interview',
};

/** A name as text: „Surname, First name(, Jr.)“, else as it is. */
function textName(s: string): RefName | null {
  const t = s.trim();
  if (!t) return null;
  const parts = t.split(',').map((x) => x.trim());
  if (parts.length >= 2 && parts[0]) return { family: parts[0], ...(parts.slice(1).join(' ').trim() ? { given: parts.slice(1).join(' ').trim() } : {}) };
  return { literal: t };
}

export function parseRis(text: string): ParsedImport {
  const out: ParsedImport = { refs: [], quotes: [], errors: [] };
  let cur: Map<string, string[]> | null = null;
  let last = '';
  let n = 0;
  const finish = () => {
    if (!cur) return;
    n++;
    const g = (...tags: string[]) => {
      for (const t of tags) {
        const v = cur!.get(t)?.find((x) => x.trim())?.trim();
        if (v) return v;
      }
      return '';
    };
    const all = (...tags: string[]) => tags.flatMap((t) => cur!.get(t) ?? []);
    const ty = g('TY').toUpperCase();
    const ref: Omit<Reference, 'id'> = {
      type: RIS_TYPES[ty] ?? 'other',
      title: g('TI', 'T1', 'CT', 'BT'),
      authors: all('AU', 'A1').map(textName).filter((x): x is RefName => !!x),
    };
    const eds = all('A2', 'ED', 'A3').map(textName).filter((x): x is RefName => !!x);
    if (eds.length && ref.type !== 'article-journal') ref.editors = eds;
    const set = (k: keyof Omit<Reference, 'id' | 'type' | 'title' | 'authors' | 'editors' | 'zotero'>, v: string) => {
      if (v) ref[k] = v;
    };
    set('key', g('ID'));
    set('year', /\d{4}/.exec(g('PY', 'Y1', 'DA'))?.[0] ?? g('PY', 'Y1'));
    set('container', ref.type === 'book' ? '' : g('T2', 'JO', 'JF', 'JA', 'BT', 'J2'));
    set('publisher', g('PB'));
    set('place', g('CY', 'PP'));
    set('edition', g('ET'));
    set('volume', g('VL'));
    set('issue', g('IS'));
    const sp = g('SP');
    const ep = g('EP');
    set('pages', (sp && ep && sp !== ep ? `${sp}–${ep}` : sp || ep).replace(/\s*-+\s*/g, '–'));
    set('doi', g('DO'));
    set('url', g('UR', 'L2'));
    set('isbn', g('SN'));
    set('accessed', g('Y2').replace(/\/+$/, '').replace(/\//g, '-'));
    set('lang', g('LA'));
    if (!ref.title && !ref.authors.length) out.errors.push(`Záznam ${n}: chybí název i autor.`);
    else {
      const quotes = all('N1').flatMap((x) => parseNoteText(/<[a-z][\s\S]*>/i.test(x) ? htmlToText(x) : x));
      out.refs.push({ ref, quotes });
    }
    cur = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9])  -(?: (.*))?$/.exec(line);
    if (m) {
      const [, tag, val = ''] = m;
      if (tag === 'TY') {
        finish();
        cur = new Map();
      }
      if (tag === 'ER') {
        finish();
        continue;
      }
      if (!cur) continue;
      const list = cur.get(tag) ?? [];
      list.push(val);
      cur.set(tag, list);
      last = tag;
    } else if (cur && last && line.trim()) {
      // A value continued on the next line (a long note).
      const list = cur.get(last)!;
      list[list.length - 1] += `\n${line}`;
    }
  }
  finish();
  if (!out.refs.length && !out.errors.length) out.errors.push('V souboru není žádný záznam RIS.');
  return out;
}

// ------------------------------------------------------------------ into the project

const digits = (s: string | undefined) => (s ?? '').replace(/[^0-9Xx]/g, '').toUpperCase();
const normDoi = (s: string | undefined) => (s ?? '').trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '');
const firstFamily = (r: Pick<Reference, 'authors'>) => fold(r.authors[0]?.family ?? r.authors[0]?.literal ?? '');

/** An existing source that is the same as the imported one: the same DOI, ISBN, key, or title + year + first author. */
export function findDuplicate(refs: readonly Reference[], r: Omit<Reference, 'id'>): Reference | undefined {
  const doi = normDoi(r.doi);
  if (doi) {
    const x = refs.find((y) => normDoi(y.doi) === doi);
    if (x) return x;
  }
  const isbn = digits(r.isbn);
  if (isbn.length >= 10) {
    const x = refs.find((y) => digits(y.isbn) === isbn);
    if (x) return x;
  }
  if (r.key) {
    const x = refs.find((y) => y.key === r.key);
    if (x) return x;
  }
  const t = fold(r.title).replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  return refs.find((y) => fold(y.title).replace(/\s+/g, ' ').trim() === t && (y.year ?? '') === (r.year ?? '') && firstFamily(y) === firstFamily(r));
}

export type DuplicateMode = 'update' | 'add' | 'skip';

export interface ImportSummary {
  added: number;
  updated: number;
  skipped: number;
  quotes: number;
  /** Entries that could not be read and items left out because of a limit. */
  errors: string[];
}

/** The source a Markdown quotation names („Novák, 2020, p. 5“): the one source with that surname and year. */
function refForCite(refs: readonly Reference[], cite: string | undefined): string | undefined {
  if (!cite) return undefined;
  const year = /\b(\d{4})\b/.exec(cite)?.[1];
  const surname = fold(cite.split(/[,(]/)[0].replace(/\s+(et al\.?|a kol\.?|and|&|a)\s.*$/i, '').trim());
  if (!surname) return undefined;
  const hits = refs.filter((r) => firstFamily(r) === surname && (!year || r.year === year));
  return hits.length === 1 ? hits[0].id : undefined;
}

/**
 * Puts a parsed file into the project: sources (a duplicate updated, added again or skipped – `mode`) and
 * their quotations as research notes (a quotation the project has already – the same source and text – is
 * not added twice). The caller records the whole import as one step of Zpět.
 */
export function applyImport(p: Project, parsed: ParsedImport, mode: DuplicateMode = 'update', now = new Date().toISOString()): ImportSummary {
  const r = ensureResearch(p);
  const sum: ImportSummary = { added: 0, updated: 0, skipped: 0, quotes: 0, errors: [...parsed.errors] };
  let full = false;
  const addQuotes = (refId: string | undefined, quotes: ImportedQuote[]) => {
    // Written as they would be (cleaned, cut to the limits), so that a long one is found again too.
    const seen = new Set<string>();
    const news: ResearchNote[] = [];
    for (const q of quotes) {
      const quote = q.quote.trim();
      if (!quote && !q.text) continue;
      const title = cleanShortText(quote || q.text || '', 80);
      const n = cleanResearchNote(newNote({ title, text: q.text ?? '', ...(refId ? { ref: refId } : {}), ...(quote ? { quote } : {}), ...(q.page ? { page: q.page } : {}) }, now));
      const id = n && JSON.stringify([n.quote ?? '', n.quote ? n.page ?? '' : '', n.text.trim()]);
      if (!n || !id || seen.has(id)) continue;
      seen.add(id);
      news.push(n);
    }
    // Imported again: a quotation – or a note without one – the source has already is skipped. Each is one note
    // of the project: the same page and comment first, then the page, then the words alone (a page changed
    // here) – so the same words on two pages are two quotations.
    const had = new Set<ResearchNote>();
    const claimed = new Set<string>();
    const same: ((x: ResearchNote, n: ResearchNote) => boolean)[] = [
      (x, n) => (n.quote ? x.quote === n.quote && x.page === n.page && x.text.trim() === n.text.trim() : !x.quote && x.text.trim() === n.text.trim()),
      (x, n) => !!n.quote && x.quote === n.quote && x.page === n.page,
      (x, n) => !!n.quote && x.quote === n.quote,
    ];
    const mine = r.notes.filter((x) => x.ref === refId);
    for (const is of same) {
      for (const n of news) {
        const x = had.has(n) ? undefined : mine.find((y) => !claimed.has(y.id) && is(y, n));
        if (!x) continue;
        claimed.add(x.id);
        had.add(n);
      }
    }
    for (const n of news) {
      if (had.has(n)) continue;
      if (r.notes.length >= RESEARCH_NOTES_MAX) {
        full = true;
        return;
      }
      r.notes.push(n);
      sum.quotes++;
    }
  };
  /** The quotations of each source together – a file may have a source in more entries. */
  const byRef = new Map<string | undefined, ImportedQuote[]>();
  const collect = (id: string | undefined, quotes: ImportedQuote[]) => {
    const list = byRef.get(id);
    if (list) for (const q of quotes) list.push(q);
    else byRef.set(id, [...quotes]);
  };
  for (const item of parsed.refs) {
    const dup = findDuplicate(r.refs, item.ref);
    let id: string | undefined;
    if (dup && mode !== 'add') {
      if (mode === 'skip') {
        sum.skipped++;
        id = dup.id;
      } else {
        // „Aktualizovat“: what the file has replaces the field, what it lacks stays (a field filled in by hand).
        const has = Object.fromEntries(Object.entries(item.ref).filter(([, v]) => (Array.isArray(v) ? v.length : v !== undefined && v !== '')));
        const next = cleanReference({ ...dup, ...has, id: dup.id });
        const i = r.refs.findIndex((x) => x.id === dup.id);
        if (next && i >= 0) r.refs[i] = next;
        sum.updated++;
        id = dup.id;
      }
    } else {
      if (r.refs.length >= RESEARCH_REFS_MAX) {
        full = true;
        continue;
      }
      const x = cleanReference({ ...newRef(), ...item.ref });
      if (!x) continue;
      r.refs.push(x);
      sum.added++;
      id = x.id;
    }
    collect(id, item.quotes);
  }
  for (const q of parsed.quotes) collect(refForCite(r.refs, q.cite), [q]);
  for (const [id, list] of byRef) addQuotes(id, list);
  if (full) sum.errors.push('Rešerše je plná (nejvýš 5000 zdrojů a 5000 poznámek) – zbytek souboru se nenačetl.');
  return sum;
}

/** The import's result in words (Czech plurals). */
export function importSummaryText(s: ImportSummary): string {
  const form = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
  const pl = (n: number, one: string, few: string, many: string) => `${n} ${form(n, one, few, many)}`;
  // The verb agrees with the count (#485, #486): přidán 1 zdroj, přidány 2 zdroje, přidáno 5 zdrojů.
  const done = (stem: string, n: number) => `${stem}${form(n, '', 'y', 'o')} ${pl(n, 'zdroj', 'zdroje', 'zdrojů')}`;
  const parts = [
    s.added ? done('přidán', s.added) : '',
    s.updated ? done('aktualizován', s.updated) : '',
    s.skipped ? done('přeskočen', s.skipped) : '',
    s.quotes ? `${pl(s.quotes, 'citát nebo poznámka', 'citáty nebo poznámky', 'citátů nebo poznámek')}` : '',
  ].filter(Boolean);
  const head = parts.length ? `Import: ${parts.join(', ')}.` : 'Import nic nepřidal.';
  return s.errors.length ? `${head} ${s.errors.length === 1 ? 'Problém' : 'Problémy'}: ${s.errors.slice(0, 5).join(' ')}${s.errors.length > 5 ? ` … (+${s.errors.length - 5})` : ''}` : head;
}

/** The project's sources as CSL-JSON (export back to a reference manager). */
export function toCslJson(refs: readonly Reference[]): string {
  const TYPE_BACK: Record<string, string> = { film: 'motion_picture' };
  const names = (list: RefName[] | undefined) => list?.map((n) => (n.literal ? { literal: n.literal } : { family: n.family, given: n.given }));
  const items = refs.map((r) => {
    const o: Record<string, unknown> = { id: r.key || r.id, ...(r.key ? { 'citation-key': r.key } : {}), type: TYPE_BACK[r.type] ?? (r.type === 'other' ? 'document' : r.type), title: r.title };
    if (r.authors.length) o.author = names(r.authors);
    if (r.editors?.length) o.editor = names(r.editors);
    if (r.year && /^\d{1,4}$/.test(r.year)) o.issued = { 'date-parts': [[Number(r.year)]] };
    else if (r.year) o.issued = { literal: r.year };
    const map: [keyof Reference, string][] = [
      ['container', 'container-title'],
      ['publisher', 'publisher'],
      ['place', 'publisher-place'],
      ['edition', 'edition'],
      ['volume', 'volume'],
      ['issue', 'issue'],
      ['pages', 'page'],
      ['doi', 'DOI'],
      ['url', 'URL'],
      ['isbn', 'ISBN'],
      ['lang', 'language'],
    ];
    for (const [k, c] of map) if (r[k]) o[c] = r[k];
    if (r.accessed) o.accessed = { raw: r.accessed };
    return o;
  });
  return JSON.stringify(items, null, 2);
}
