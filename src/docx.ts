/**
 * Word documents (.docx) imported as a screenplay (#301). Untrusted input: the archive through our own
 * ZIP reader with size caps (`unzip.ts`, zip bomb), the XML through the safe reader of the FDX import
 * (`parseXml`: no DTD or entities, limits). Only the text of the body's paragraphs is taken – no
 * macros, embedded objects, images, fields' code, comments or deleted tracked changes; nothing runs.
 *
 * A paragraph's element comes from its style when it names one ("Scene Heading", "Character",
 * "Dialogue" … as screenwriting templates and other apps' exports have), else from its indentation and
 * capitals (`layoutimport.ts`). A document with neither is read as Fountain-like text.
 */
import { kid, kids, parseXml, type XNode } from './fdx';
import { isTitleField } from './fountain';
import { cueName, isAllCaps, looksLaidOut, TRANSITION, type LayoutLine } from './layoutimport';
import { SCENE_RE } from './scenes';
import { openZip } from './unzip';
import { hasFormat, sameFormat, type Format, type HlColor, type Run } from './textmarks';

/** Characters of one paragraph (as IMPORT_MAX_CHARS – no import from scriptimport, it imports this module). */
const IMPORT_LINE_MAX = 200_000;
import type { ElementType } from './types';

/** Unpacked size caps (bytes) of the parts read. */
export const DOCX_LIMITS = { document: 24 * 1024 * 1024, styles: 8 * 1024 * 1024 };

export interface DocxContent {
  /** Paragraphs with their layout. */
  lines: LayoutLine[];
  /** The paragraphs carry a screenplay layout (styles or indentation): read by layout, else as Fountain text. */
  laidOut: boolean;
  /** The plain text (paragraph per line, empty paragraphs as empty lines) for the Fountain reading. */
  text: string;
  /** The paragraphs' text with its direct formatting (#353, D-175), a line break after each; null = none formatted. */
  runs: Run[] | null;
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s_-]+/g, '');

/** Paragraph style names of screenwriting templates (English and Czech) → element. */
const STYLE_TYPES: Record<string, ElementType | 'general'> = {
  sceneheading: 'scene',
  scene: 'scene',
  slugline: 'scene',
  scena: 'scene',
  zahlavisceny: 'scene',
  action: 'action',
  akce: 'action',
  general: 'general',
  obecny: 'general',
  shot: 'shot',
  zaber: 'shot',
  newact: 'act',
  endofact: 'act',
  novyakt: 'act',
  character: 'character',
  charactername: 'character',
  postava: 'character',
  parenthetical: 'parenthetical',
  parenthesis: 'parenthetical',
  poznamka: 'parenthetical',
  dialogue: 'dialogue',
  dialog: 'dialogue',
  replika: 'dialogue',
  transition: 'transition',
  prechod: 'transition',
};

interface StyleInfo {
  type?: ElementType | 'general';
  indent?: number;
  align?: 'center' | 'right';
  caps?: boolean;
}

const attr = (n: XNode | undefined, name: string) => n?.attrs[`w:${name}`];
/** Twips (1/1440 inch) → characters of Courier 12 pt (10 per inch). */
const twipsToChars = (v: string | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) ? n / 144 : undefined;
};
const alignOf = (jc: string | undefined): StyleInfo['align'] => (jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : undefined);
const onOff = (n: XNode | undefined) => (n ? !/^(0|false|off)$/i.test(attr(n, 'val') ?? '') : undefined);

/** Paragraph styles by id, with what they inherit (basedOn, at most 10 deep). */
function readStyles(xml: string | null): Map<string, StyleInfo> {
  const out = new Map<string, StyleInfo>();
  if (!xml) return out;
  const root = kid(parseXml(xml), 'w:styles');
  if (!root) return out;
  const raw = new Map<string, { base?: string; info: StyleInfo }>();
  for (const s of kids(root, 'w:style')) {
    if ((attr(s, 'type') ?? 'paragraph') !== 'paragraph') continue;
    const id = attr(s, 'styleId');
    if (!id) continue;
    const name = attr(kid(s, 'w:name'), 'val') ?? id;
    const ppr = kid(s, 'w:pPr');
    const ind = kid(ppr, 'w:ind');
    const f = fold(name);
    const info: StyleInfo = {
      type: Object.prototype.hasOwnProperty.call(STYLE_TYPES, f) ? STYLE_TYPES[f] : undefined,
      indent: twipsToChars(attr(ind, 'left') ?? attr(ind, 'start')),
      align: alignOf(attr(kid(ppr, 'w:jc'), 'val')),
      caps: onOff(kid(kid(s, 'w:rPr'), 'w:caps')),
    };
    raw.set(id, { base: attr(kid(s, 'w:basedOn'), 'val'), info });
  }
  const resolve = (id: string, depth: number): StyleInfo => {
    const r = raw.get(id);
    if (!r) return {};
    const base = r.base && depth < 10 ? resolve(r.base, depth + 1) : {};
    return {
      type: r.info.type ?? base.type,
      indent: r.info.indent ?? base.indent,
      align: r.info.align ?? base.align,
      caps: r.info.caps ?? base.caps,
    };
  };
  for (const id of raw.keys()) out.set(id, resolve(id, 0));
  return out;
}

/** Elements whose content is never text of the paragraph (deleted changes, field code, drawings, text boxes). */
const SKIP = new Set(['w:del', 'w:moveFrom', 'w:instrText', 'w:delText', 'w:drawing', 'w:pict', 'mc:AlternateContent', 'w:object', 'w:footnoteReference', 'w:endnoteReference', 'w:commentReference', 'w:pPr', 'w:rPr']);

/** Word's highlight colours → the app's (#353); others (black, white, grey …) none. */
const DOCX_HL: Record<string, HlColor> = { yellow: 'yellow', green: 'green', brightGreen: 'green', darkGreen: 'green', cyan: 'blue', blue: 'blue', darkBlue: 'blue', darkCyan: 'blue', magenta: 'pink', darkMagenta: 'violet', red: 'pink', darkRed: 'pink', darkYellow: 'orange' };

/** The direct formatting of a run (#353): bold, italic, underline, strikethrough, highlight. */
function runFormat(rPr: XNode | undefined): Format {
  const f: Format = {};
  if (!rPr) return f;
  if (onOff(kid(rPr, 'w:b'))) f.bold = true;
  if (onOff(kid(rPr, 'w:i'))) f.italic = true;
  const u = kid(rPr, 'w:u');
  if (u && !/^none$/i.test(attr(u, 'val') ?? 'single')) f.underline = true;
  if (onOff(kid(rPr, 'w:strike')) || onOff(kid(rPr, 'w:dstrike'))) f.strike = true;
  const hv = attr(kid(rPr, 'w:highlight'), 'val') ?? '';
  const hl = Object.prototype.hasOwnProperty.call(DOCX_HL, hv) ? DOCX_HL[hv] : undefined;
  if (hl) f.highlight = hl;
  return f;
}

/** A paragraph's text (runs, links, insertions, content controls), tabs and breaks kept; whether it breaks the page. */
function paraText(p: XNode): { text: string; caps: boolean; pageBreak: boolean; runs: Run[] } {
  let text = '';
  let caps = false;
  let pageBreak = false;
  const runs: Run[] = [];
  let fmt: Format = {};
  const add = (t: string) => {
    text += t;
    const last = runs[runs.length - 1];
    if (last && sameFormat(last.f, fmt)) last.t += t;
    else runs.push({ t, f: fmt });
  };
  const walk = (n: XNode) => {
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      if (SKIP.has(c.name)) continue;
      if (c.name === 'w:t') {
        for (const t of c.children) if (typeof t === 'string') add(t);
      } else if (c.name === 'w:tab') add('\t');
      else if (c.name === 'w:br' || c.name === 'w:cr') {
        if (attr(c, 'type') === 'page') pageBreak = true;
        else add('\n');
      } else if (c.name === 'w:noBreakHyphen') add('-');
      else if (c.name === 'w:r') {
        if (onOff(kid(kid(c, 'w:rPr'), 'w:caps'))) caps = true;
        const was = fmt;
        fmt = runFormat(kid(c, 'w:rPr'));
        walk(c);
        fmt = was;
      } else walk(c);
    }
  };
  walk(p);
  return { text, caps, pageBreak, runs };
}

/** Reads a .docx file's paragraphs. Throws ZipError / FdxError with a message for the user. */
export async function readDocx(bytes: Uint8Array): Promise<DocxContent> {
  const zip = openZip(bytes);
  const docXml = await zip.text('word/document.xml', DOCX_LIMITS.document);
  if (docXml === null) throw new Error('Soubor není dokument Wordu (.docx) – chybí jeho text.');
  const styles = readStyles(await zip.text('word/styles.xml', DOCX_LIMITS.styles));
  const body = kid(kid(parseXml(docXml), 'w:document'), 'w:body');
  if (!body) throw new Error('Dokument Wordu neobsahuje text.');

  const paras: XNode[] = [];
  const collect = (n: XNode, depth: number) => {
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      if (c.name === 'w:p') paras.push(c);
      // Tables, content controls, custom XML and insertions hold paragraphs too.
      else if (depth < 16 && /^w:(tbl|tr|tc|sdt|sdtContent|customXml|ins|moveTo|smartTag)$/.test(c.name)) collect(c, depth + 1);
    }
  };
  collect(body, 0);

  const lines: LayoutLine[] = [];
  const plain: string[] = [];
  const runs: Run[] = [];
  let formatted = false;
  let page = 1;
  let anyBreak = false;
  let blank = true;
  let hinted = 0;
  for (const p of paras) {
    const ppr = kid(p, 'w:pPr');
    const st = styles.get(attr(kid(ppr, 'w:pStyle'), 'val') ?? '') ?? styles.get('Normal') ?? {};
    if (onOff(kid(ppr, 'w:pageBreakBefore'))) {
      page++;
      anyBreak = true;
    }
    const { text: raw, caps, pageBreak, runs: own } = paraText(p);
    for (const r of own) {
      if (hasFormat(r.f)) formatted = true;
      runs.push(r);
    }
    runs.push({ t: '\n', f: {} });
    const lead = /^[ \t]*/.exec(raw)![0];
    if (raw.length > IMPORT_LINE_MAX) throw new Error('Dokument obsahuje příliš dlouhý odstavec.');
    const text = raw.slice(lead.length).replace(/\t/g, ' ').trimEnd();
    const ind = kid(ppr, 'w:ind');
    const indent = (twipsToChars(attr(ind, 'left') ?? attr(ind, 'start')) ?? st.indent ?? 0) + [...lead].reduce((n, ch) => n + (ch === '\t' ? 5 : 1), 0);
    if (text) {
      // Line breaks inside a paragraph (Shift+Enter) stay in one element.
      lines.push({ text, indent, blank, para: true, hint: st.type, align: alignOf(attr(kid(ppr, 'w:jc'), 'val')) ?? st.align, caps: caps || st.caps, page });
      if (st.type && st.type !== 'general') hinted++;
      blank = false;
    } else blank = true;
    plain.push(raw.replace(/\t/g, ' '));
    if (pageBreak) {
      page++;
      anyBreak = true;
    }
  }
  if (!anyBreak) for (const l of lines) delete l.page;
  const laidOut = hinted >= 3 || looksLaidOut(lines);
  return { lines, laidOut, text: flatToFountain(plain), runs: formatted ? runs : null };
}

/** A name of a character in a document without a layout: a short line in capitals. */
const isCue = (t: string) => t.length <= 40 && isAllCaps(t) && !SCENE_RE.test(t) && !/:$/.test(t) && !t.endsWith('.');

/**
 * Whether every paragraph is its own element although the document has empty ones (#690): a few of them, or only
 * between scenes. Compared are the places where an element surely begins: without an empty paragraph before it
 * (a heading, a transition, a name after a finished sentence), and with one. A sentence right under another one
 * counts less, and not at all where lines are broken in the middle of sentences (a text wrapped line by line).
 */
function ownElements(paras: readonly string[]): boolean {
  let [strong, weak, wrapped, apart, together] = [0, 0, 0, 0, 0];
  let prev = '';
  let gap = false;
  let speech = false;
  /** Names with a text after them (behind an empty paragraph). */
  const names = new Map<string, number>();
  const done = (t: string) => /[.!?…:;][)"“”’»]*$/.test(t.slice(-10));
  const heading = (t: string) => SCENE_RE.test(t);
  const transition = (t: string) => t.endsWith(':') && t.length <= 200 && isAllCaps(t);
  paras.forEach((p, i) => {
    const t = p.trim();
    if (!t) {
      gap = true;
      return;
    }
    const cue = isCue(t) && !/[!?…,;]$/.test(t);
    if (prev && gap) {
      if (!heading(t)) apart++;
      speech = false;
      const before = cueName(prev).toUpperCase();
      if (isCue(prev) && !TRANSITION.test(prev) && !isCue(t) && !heading(t)) names.set(before, (names.get(before) ?? 0) + 1);
    } else if (prev) {
      together++;
      if (heading(t) || transition(t)) strong++;
      else if (cue && !isCue(prev) && (done(prev) || heading(prev))) strong += paras[i + 1]?.trim() ? 1 : 0;
      else if (!speech && !heading(prev) && !isCue(prev)) {
        if (done(prev) && !/^\p{Ll}/u.test(t)) weak++;
        else wrapped++;
      }
    }
    speech = cue || (speech && !heading(t) && !transition(t));
    prev = t;
    gap = false;
  });
  // An empty paragraph between every two: the names are told from captions by coming again (a dialogue of two).
  if (!together) return [...names.values()].filter((n) => n > 1).length > 1;
  const score = strong + (wrapped >= weak ? 0 : weak / 4);
  return strong ? score >= apart : score > apart;
}

/**
 * Paragraphs of a document without a screenplay layout → Fountain text. Where empty paragraphs separate the
 * elements they are the blank lines; else (none, or only here and there, #690) every paragraph is its own element,
 * except that a cue (a short line in capitals) keeps the paragraphs after it as its dialogue.
 */
export function flatToFountain(paras: string[]): string {
  const from = paras.findIndex((p) => p.trim());
  if (from < 0) return paras.join('\n');
  let to = paras.length;
  while (!paras[to - 1].trim()) to--;
  let body = paras.slice(from, to);
  const out: string[] = [];
  if (body.some((p) => !p.trim())) {
    // The fields of a title page („Title: …“) end with the first empty paragraph.
    const head = isTitleField(body[0]) ? body.findIndex((p) => !p.trim()) : 0;
    const script = body.slice(body.findIndex((p, i) => i >= head && !!p.trim()));
    if (script.some((p) => !p.trim()) ? !ownElements(script) : !head) return paras.join('\n');
    if (head) out.push(...body.slice(0, head), '');
    body = script.filter((p) => p.trim());
  }
  let inDialogue = false;
  for (const p of body) {
    const t = p.trim();
    if (isCue(t)) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      out.push(t);
      inDialogue = true;
      continue;
    }
    if (inDialogue && (t.startsWith('(') || out[out.length - 1] !== '')) {
      out.push(t);
      // A parenthetical keeps the dialogue going; the dialogue's own paragraph ends it.
      if (!t.startsWith('(')) {
        out.push('');
        inDialogue = false;
      }
      continue;
    }
    inDialogue = false;
    if (out.length && out[out.length - 1] !== '') out.push('');
    out.push(t, '');
  }
  return out.join('\n');
}
