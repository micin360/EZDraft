/**
 * Text formatting in and out of other formats (#353, D-175): Fountain emphasis (`**bold**`, `*italic*`,
 * `_underline_`, `\*` a literal asterisk), Final Draft's `<Text Style="Bold+Italic" Background="#…">`, HTML on
 * the clipboard (written for Word / Docs; read only for bold, italic, underline and strikethrough – Q3), and the
 * formatting of another reading of the same text put onto the elements an import made (`alignRuns`).
 *
 * Reading HTML from the clipboard is reading untrusted input: it is parsed into an inert document (DOMParser –
 * no scripts run, no images or styles load), only text and these few marks are taken from it, nothing of it is
 * ever put into the page, and it has limits on size and depth.
 */
import { cleanFootNote, HL_COLORS, fromRuns, isHlColor, sameSpans, STYLE_KINDS, tidy, wholeRuns, wholeSpans, type Format, type HlColor, type Run, type Span, type StyleKind } from './textmarks';
import { inPair } from './textdiff';

// ------------------------------------------------------------------ Fountain

/** Lines longer than this are read and written without emphasis (the patterns are not for megabytes). */
const EMPHASIS_LINE_MAX = 10_000;
const ESC_STAR = '\uE000';
const ESC_UNDER = '\uE001';

interface Pattern {
  re: RegExp;
  kinds: StyleKind[];
  delim: number;
}
// Earliest match wins; at the same place the longer delimiter. The text inside starts and ends with no space;
// an underline only between words (so „file_name_x“ stays as it is).
const PATTERNS: Pattern[] = [
  { re: /\*\*\*(?=\S)([^\n]+?)(?<=\S)\*\*\*/, kinds: ['bold', 'italic'], delim: 3 },
  { re: /\*\*(?=\S)([^\n]+?)(?<=\S)\*\*/, kinds: ['bold'], delim: 2 },
  { re: /\*(?=[^\s*])([^\n]*?)(?<=[^\s*])\*/, kinds: ['italic'], delim: 1 },
  { re: /(?<![\p{L}\p{N}_\\])_(?=\S)([^\n]+?)(?<=\S)_(?![\p{L}\p{N}_])/u, kinds: ['underline'], delim: 1 },
];

function parseInline(s: string, depth: number): { text: string; spans: Span[] } {
  let text = '';
  const spans: Span[] = [];
  let pos = 0;
  // Each pattern's next match from `pos`, searched again only once `pos` passed it – a pattern that never
  // matches costs one search, not one per match of another (G4: no polynomial blow-up on long lines). The
  // patterns look behind only at a delimiter just matched, so searching the whole line equals searching its rest.
  const next = PATTERNS.map(() => ({ at: -1, m: null as RegExpExecArray | null }));
  const find = (i: number): RegExpExecArray | null => {
    const c = next[i];
    if (c.at >= 0 && (!c.m || c.m.index >= pos)) return c.m;
    const re = new RegExp(PATTERNS[i].re.source, PATTERNS[i].re.flags + 'g');
    re.lastIndex = pos;
    c.m = re.exec(s);
    c.at = pos;
    return c.m;
  };
  const marked = depth < 6 && /[*_]/.test(s);
  while (pos < s.length) {
    let best: { i: number; end: number; inner: string; kinds: StyleKind[] } | null = null;
    if (marked) {
      PATTERNS.forEach((p, i) => {
        const m = find(i);
        if (m && (!best || m.index < best.i)) best = { i: m.index, end: m.index + m[0].length, inner: m[1], kinds: p.kinds };
      });
    }
    const hit = best as { i: number; end: number; inner: string; kinds: StyleKind[] } | null;
    if (!hit) {
      text += s.slice(pos);
      break;
    }
    text += s.slice(pos, hit.i);
    const inner = parseInline(hit.inner, depth + 1);
    const at = text.length;
    for (const sp of inner.spans) spans.push({ ...sp, s: sp.s + at, e: sp.e + at });
    if (inner.text) for (const k of hit.kinds) spans.push({ s: at, e: at + inner.text.length, k });
    text += inner.text;
    pos = hit.end;
  }
  return { text, spans };
}

/** Fountain emphasis of a text → the plain text and its spans (line by line; `\*` and `\_` are the characters). */
export function parseEmphasis(src: string): { text: string; spans: Span[] } {
  if (!/[*_\\]/.test(src)) return { text: src, spans: [] };
  let text = '';
  const spans: Span[] = [];
  src.split('\n').forEach((line, n) => {
    if (n) text += '\n';
    if (line.length > EMPHASIS_LINE_MAX || !/[*_\\]/.test(line)) {
      text += line;
      return;
    }
    // A text that has the escape stand-ins itself keeps its backslashes (never mixed up with them).
    const esc = !line.includes(ESC_STAR) && !line.includes(ESC_UNDER);
    const pre = esc ? line.replace(/\\\*/g, ESC_STAR).replace(/\\_/g, ESC_UNDER) : line;
    const r = parseInline(pre, 0);
    const at = text.length;
    text += esc ? r.text.replace(/\uE000/g, '*').replace(/\uE001/g, '_') : r.text;
    for (const s of r.spans) spans.push({ ...s, s: s.s + at, e: s.e + at });
  });
  return { text, spans: tidy(spans, text.length) };
}

const MARKER: Record<'bold' | 'italic' | 'underline', string> = { underline: '_', bold: '**', italic: '*' };
const FOUNTAIN_KINDS = ['underline', 'bold', 'italic'] as const;

/** The spans Fountain can say of one line: bold, italic, underline, without spaces at their ends. */
function lineSpans(line: string, spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const m of wholeSpans(line, spans)) {
    if (!(FOUNTAIN_KINDS as readonly string[]).includes(m.k)) continue;
    let s = m.s;
    let e = m.e;
    while (s < e && /\s/.test(line[s])) s++;
    while (e > s && /\s/.test(line[e - 1])) e--;
    if (e > s) out.push({ s, e, k: m.k });
  }
  return tidy(out, line.length);
}

/** Markers around the spans of one line, properly nested (a kind closing under another closes and reopens it). */
function markLine(line: string, spans: readonly Span[], escape: boolean): string {
  const esc = (t: string) => (escape ? t.replace(/([*_])/g, '\\$1') : t);
  const cuts = new Set<number>([0, line.length]);
  for (const m of spans) cuts.add(m.s).add(m.e);
  const at = [...cuts].filter((x) => x >= 0 && x <= line.length).sort((a, b) => a - b);
  const open: (typeof FOUNTAIN_KINDS)[number][] = [];
  let out = '';
  for (let i = 0; i < at.length; i++) {
    const x = at[i];
    const want = FOUNTAIN_KINDS.filter((k) => spans.some((m) => m.k === k && m.s <= x && x < m.e));
    // Close from the innermost what ends here or sits inside something that ends here.
    let keep = 0;
    while (keep < open.length && want.includes(open[keep])) keep++;
    for (let j = open.length - 1; j >= keep; j--) out += MARKER[open[j]];
    open.length = keep;
    for (const k of want) if (!open.includes(k)) {
      out += MARKER[k];
      open.push(k);
    }
    if (i < at.length - 1) out += esc(line.slice(x, at[i + 1]));
  }
  for (let j = open.length - 1; j >= 0; j--) out += MARKER[open[j]];
  return out;
}

/**
 * A text with its bold, italic and underline as Fountain emphasis. Literal `*` / `_` that a reader would take
 * for emphasis are written `\*` / `\_`. A line that wouldn't read back as written loses its emphasis (never its
 * text). Strikethrough and highlights have no Fountain form.
 */
export function writeEmphasis(text: string, spans: readonly Span[]): string {
  const lines = text.split('\n');
  let at = 0;
  const out = lines.map((line) => {
    const mine = lineSpans(line, spans.map((m) => ({ ...m, s: m.s - at, e: m.e - at })).filter((m) => m.e > 0 && m.s < line.length).map((m) => ({ ...m, s: Math.max(0, m.s), e: Math.min(line.length, m.e) })));
    at += line.length + 1;
    if (line.length > EMPHASIS_LINE_MAX) return line;
    const reads = (t: string, want: Span[]) => {
      const r = parseEmphasis(t);
      return r.text === line && sameSpans(lineSpans(line, r.spans), want);
    };
    if (!/[*_\\]/.test(line) && !mine.length) return line;
    for (const escape of [false, true]) {
      const t = markLine(line, mine, escape);
      if (reads(t, mine)) return t;
    }
    // The emphasis can't be said here: the text as it is (escaped where it would read as emphasis).
    return reads(line, []) ? line : line.replace(/([*_])/g, '\\$1');
  });
  return out.join('\n');
}

// ------------------------------------------------------------------ Final Draft (.fdx)

/** Final Draft's 16-bit colour („#FFFFE0E06666“ or „#FFE066“) → the nearest highlight colour; white / none = none. */
export function fdxColor(v: string | undefined): HlColor | undefined {
  const m = /^#?([0-9a-f]{12}|[0-9a-f]{6})$/i.exec((v ?? '').trim());
  if (!m) return undefined;
  const h = m[1];
  const ch = (i: number) => (h.length === 12 ? parseInt(h.slice(i * 4, i * 4 + 2), 16) : parseInt(h.slice(i * 2, i * 2 + 2), 16));
  const rgb = [ch(0), ch(1), ch(2)];
  if (rgb.every((c) => c >= 0xf0)) return undefined; // white: no highlight
  let best: HlColor | undefined;
  let dist = Infinity;
  for (const c of HL_COLORS) {
    const x = [1, 3, 5].map((i) => parseInt(c.rgb.slice(i, i + 2), 16));
    const d = x.reduce((n, v, i) => n + (v - rgb[i]) ** 2, 0);
    if (d < dist) {
      dist = d;
      best = c.id;
    }
  }
  return best;
}

/** The format of an FDX `<Text>` run from its attributes. */
export function fdxFormat(attrs: Record<string, string>): Format {
  const f: Format = {};
  const style = (attrs.Style ?? '').split('+').map((s) => s.trim().toLowerCase());
  if (style.includes('bold')) f.bold = true;
  if (style.includes('italic')) f.italic = true;
  if (style.includes('underline')) f.underline = true;
  if (style.includes('strikeout') || style.includes('strikethrough')) f.strike = true;
  const hl = fdxColor(attrs.Background);
  if (hl) f.highlight = hl;
  return f;
}

/** The attributes of an FDX `<Text>` run (with a leading space; '' = plain). */
export function fdxRunAttrs(f: Format): string {
  const style = [f.bold && 'Bold', f.italic && 'Italic', f.underline && 'Underline', f.strike && 'Strikeout'].filter(Boolean).join('+');
  let out = style ? ` Style="${style}"` : '';
  // Only a palette colour (an unknown value writes nothing).
  const c = HL_COLORS.find((x) => x.id === f.highlight)?.rgb;
  if (c) {
    const w = (i: number) => c.slice(i, i + 2).toUpperCase().repeat(2);
    out += ` Background="#${w(1)}${w(3)}${w(5)}"`;
  }
  return out;
}

// ------------------------------------------------------------------ HTML (clipboard)

const escHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Word's highlight colours (`mso-highlight`, as Word itself writes HTML) nearest to the palette (#540): yellow,
 * bright green, turquoise, pink. Orange and violet have no light highlight in Word (its violet and dark yellow
 * would hide the text) – they go as the exact colour of the background (Word: shading of the characters).
 */
const WORD_HL: Partial<Record<HlColor, string>> = { yellow: 'yellow', green: 'lime', blue: 'aqua', pink: 'fuchsia' };

/** Paragraphs with their formatting as HTML for the clipboard (Word, Docs, mail and this app read it). */
export function toHtml(paras: readonly { text: string; spans: readonly Span[] }[]): string {
  const body = paras
    .map((p) => {
      const inner = wholeRuns(p.text, p.spans)
        .map((r) => {
          let h = escHtml(r.t).replace(/\n/g, '<br>');
          if (r.f.strike) h = `<s>${h}</s>`;
          if (r.f.underline) h = `<u>${h}</u>`;
          if (r.f.italic) h = `<i>${h}</i>`;
          if (r.f.bold) h = `<b>${h}</b>`;
          // Only a palette colour ever gets into the attributes (never a value from elsewhere).
          const hl = HL_COLORS.find((c) => c.id === r.f.highlight);
          // A span with `background` and Word's `mso-highlight` (#540): Word takes no <mark> (HTML5) as a highlight.
          if (hl) h = `<span data-hl="${hl.id}" style="background:${hl.rgb}${WORD_HL[hl.id] ? `;mso-highlight:${WORD_HL[hl.id]}` : ''}">${h}</span>`;
          // A footnote (#359): on its character, for this app only (elsewhere the character stays plain).
          if (r.f.fn) h = `<span data-fn="${escHtml(r.f.fn.id)}" data-fn-text="${escHtml(r.f.fn.text)}">${h}</span>`;
          return h;
        })
        .join('');
      return `<p>${inner || '<br>'}</p>`;
    })
    .join('');
  return `<meta charset="utf-8"><meta name="${OWN_HTML}" content="1">${body}`;
}

export const HTML_LIMITS = { chars: 2_000_000, nodes: 100_000, depth: 64 } as const;
/** The mark of this app's own clipboard HTML: only from it a highlight is taken (Q3 – from elsewhere B/I/U/S). */
const OWN_HTML = 'aidraft-marks';
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'TITLE', 'HEAD', 'XML', 'OBJECT', 'IFRAME', 'SVG', 'MATH', 'SELECT', 'TEXTAREA']);
const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TR', 'BLOCKQUOTE', 'PRE', 'TABLE', 'UL', 'OL', 'SECTION', 'ARTICLE']);

/** The few marks of one element (tag, then its inline style – Google Docs wraps all in `<b style="font-weight:normal">`). */
function elementFormat(el: Element, f: Format, own: boolean): Format {
  const out: Format = { ...f };
  const tag = el.tagName.toUpperCase();
  if (tag === 'B' || tag === 'STRONG') out.bold = true;
  if (tag === 'I' || tag === 'EM') out.italic = true;
  if (tag === 'U' || tag === 'INS') out.underline = true;
  if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') out.strike = true;
  // Only this app's own highlight (its colour id), never a colour from elsewhere: a span (#540) or a <mark> (written
  // by earlier versions – another window of one may still be open).
  if ((tag === 'MARK' || tag === 'SPAN') && own && el.hasAttribute('data-hl')) {
    const c = el.getAttribute('data-hl');
    if (isHlColor(c)) out.highlight = c;
  }
  // Only this app's own footnote (#359): a valid id and text, on the one character it wraps.
  if (tag === 'SPAN' && own && el.hasAttribute('data-fn')) {
    const n = cleanFootNote({ id: el.getAttribute('data-fn'), text: el.getAttribute('data-fn-text') ?? '' });
    if (n) out.fn = n;
  }
  const style = (el.getAttribute('style') ?? '').slice(0, 2000);
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const val = decl.slice(i + 1).trim().toLowerCase();
    if (prop === 'font-weight') {
      const n = Number(val);
      if (val === 'bold' || val === 'bolder' || (Number.isFinite(n) && n >= 600)) out.bold = true;
      else if (val === 'normal' || val === 'lighter' || (Number.isFinite(n) && n < 600)) delete out.bold;
    } else if (prop === 'font-style') {
      if (/italic|oblique/.test(val)) out.italic = true;
      else if (val === 'normal') delete out.italic;
    } else if (prop === 'text-decoration' || prop === 'text-decoration-line') {
      if (/\bnone\b/.test(val)) {
        delete out.underline;
        delete out.strike;
      }
      if (/underline/.test(val)) out.underline = true;
      if (/line-through/.test(val)) out.strike = true;
    }
  }
  return out;
}

/**
 * The text of clipboard HTML with its bold, italic, underline and strikethrough (and this app's own highlights);
 * null = nothing to take (too large, not parsable, no formatting at all).
 */
export function htmlRuns(html: string): Run[] | null {
  if (!html || html.length > HTML_LIMITS.chars || typeof DOMParser === 'undefined') return null;
  // Far more tags than the walk would take = not parsed at all (the parser builds the whole tree first).
  let tags = 0;
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', i + 1)) if (++tags > HTML_LIMITS.nodes * 2) return null;
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
  } catch {
    return null;
  }
  const own = !!doc.querySelector(`meta[name="${OWN_HTML}"]`);
  const runs: Run[] = [];
  let nodes = 0;
  let any = false;
  // One footnote = one character (#359): a footnote's element over more text marks its first character only.
  const fnSeen = new Set<string>();
  const push = (t: string, f: Format) => {
    if (!t) return;
    if (f.fn) {
      const { fn, ...rest } = f;
      if (fnSeen.has(fn.id)) f = rest;
      else {
        fnSeen.add(fn.id);
        const one = inPair(t, 1) ? 2 : 1; // an emoji is one character
        if (t.length > one) {
          add(t.slice(0, one), f);
          t = t.slice(one);
          f = rest;
        }
      }
    }
    add(t, f);
  };
  const add = (t: string, f: Format) => {
    const last = runs[runs.length - 1];
    if (last && STYLE_KINDS.every((k) => !!last.f[k] === !!f[k]) && last.f.highlight === f.highlight && last.f.fn?.id === f.fn?.id) last.t += t;
    else runs.push({ t, f });
    if (STYLE_KINDS.some((k) => f[k]) || f.highlight || f.fn) any = true;
  };
  const walk = (n: Node, f: Format, depth: number): boolean => {
    for (const c of Array.from(n.childNodes)) {
      if (++nodes > HTML_LIMITS.nodes) return false;
      if (c.nodeType === 3) push(c.nodeValue ?? '', f);
      else if (c.nodeType === 1) {
        const el = c as Element;
        const tag = el.tagName.toUpperCase();
        if (SKIP_TAGS.has(tag)) continue;
        if (tag === 'BR') {
          push('\n', {});
          continue;
        }
        const block = BLOCK_TAGS.has(tag);
        if (block) push('\n', {});
        if (depth >= HTML_LIMITS.depth || !walk(el, elementFormat(el, f, own), depth + 1)) return false;
        if (block) push('\n', {});
      }
    }
    return true;
  };
  if (!doc.body || !walk(doc.body, {}, 0)) return null;
  return any ? runs : null;
}

// ------------------------------------------------------------------ formatting of another reading of the text

const isWs = (c: string) => /\s/.test(c);
const same = (a: string, b: string) => a === b || a.toLowerCase() === b.toLowerCase() || (isWs(a) && isWs(b));

/**
 * The formatting of `source` (the same text read another way: the HTML of a paste, a Word document's runs) put
 * onto texts made from it in order (the elements of an import or a paste) – character by character, spaces and
 * the case of letters may differ. A text that can't be found keeps no formatting; the next ones go on.
 */
export function alignRuns(source: readonly Run[], texts: readonly string[]): Span[][] {
  const src = source.map((r) => r.t).join('');
  const starts: number[] = [];
  let n = 0;
  for (const r of source) {
    starts.push(n);
    n += r.t.length;
  }
  const fmtAt = (j: number): Format => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= j) lo = mid;
      else hi = mid - 1;
    }
    return source[lo]?.f ?? {};
  };
  let j = 0;
  const tryAt = (t: string, from: number): { f: Format[]; end: number } | null => {
    const f: Format[] = [];
    let k = from;
    for (const ch of t) {
      // One code unit at a time (a surrogate pair compares as two).
      for (let u = 0; u < ch.length; u++) {
        const c = ch[u];
        while (k < src.length && !same(src[k], c) && isWs(src[k])) k++;
        if (k < src.length && same(src[k], c)) f.push(fmtAt(k++));
        else if (isWs(c)) f.push({});
        else return null;
      }
    }
    return { f, end: k };
  };
  return texts.map((t) => {
    if (!t) return [];
    let r = tryAt(t, j);
    if (!r) {
      // Found again by its start (the text before it was left out – a title page, a note).
      const head = t.replace(/^\s+/, '').slice(0, 24);
      // Only within a window ahead (never the whole rest again for every text not found).
      const i = head ? src.slice(j, j + 200_000 + head.length).indexOf(head) : -1;
      if (i >= 0) r = tryAt(t, j + i);
    }
    if (!r) return [];
    j = r.end;
    const f = r.f;
    // (A footnote on an emoji is on its second half only – one character.)
    const runs: Run[] = f.map((x, i) => ({ t: t[i], f: x.fn && inPair(t, i + 1) && f[i + 1].fn?.id === x.fn.id ? { ...x, fn: undefined } : x }));
    return fromRuns(runs);
  });
}
