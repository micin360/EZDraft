/**
 * Script import (#301): one way in for every screenplay file – Final Draft (.fdx), Fountain, plain text,
 * Markdown, Word (.docx) and PDF – by the file picker or by dropping the file on the window. The file is
 * untrusted input: size limits per format, our own safe readers (XML, ZIP), text only (never HTML or
 * anything that runs), pdf.js only through an injected loader (lazy, in a worker, no network).
 *
 * The result is shown in a preview (`importpreview.ts`) before it becomes a new project; the open project
 * is never changed. Elements map to the six types EZDraft has (#10 / #297 add more: `layoutimport.ts`,
 * `docx.ts` and `fdx.ts` have one place each to extend).
 */
import { clipText, wellFormed } from './shorttext';
import { inPair } from './textdiff';
import { readDocx } from './docx';
import { FdxError, importNote, looksLikeFdx, parseFdx, type ImportedNote } from './fdx';
import { parseFountain } from './fountain';
import { layoutToScript, looksLaidOut, textLines, type LayoutScript } from './layoutimport';
import { pdfLines, PDF_LIMITS, type PdfPage } from './pdfimport';
import { getAuthor } from './identity';
import { partErrText } from './lazypart';
import { ELEMENT_ORDER, newProject, normalizeProject, uid, type Block, type ElementType, type Project, type RevisionState, type SceneLock, type ScriptNote, STANDARD_GEOMETRY, type StoredFormat, type TitleMeta } from './types';
import { ZipError } from './unzip';
import { decodeText } from './textdecode';
import { flatMarks, groupMarks, shiftMany, tidy, type Run, type TextMark } from './textmarks';
import { alignRuns } from './markcodec';

export type ImportFormat = 'fdx' | 'fountain' | 'txt' | 'md' | 'docx' | 'pdf';
/** How plain text is read: recognised automatically, as Fountain, or by its indentation. */
export type TextMode = 'auto' | 'fountain' | 'layout';

export const FORMAT_LABELS: Record<ImportFormat, string> = {
  fdx: 'Final Draft (.fdx)',
  fountain: 'Fountain',
  txt: 'Prostý text',
  md: 'Markdown',
  docx: 'Word (.docx)',
  pdf: 'PDF',
};

/** Extensions offered by the picker (besides project files). */
export const IMPORT_EXTENSIONS = ['fdx', 'fountain', 'spmd', 'txt', 'md', 'markdown', 'docx', 'pdf'];

/** Size limits of the file itself (bytes): text formats like D-122 (20 MB), documents 50 MB. */
export const IMPORT_MAX_BYTES: Record<ImportFormat, number> = {
  fdx: 20 * 1024 * 1024,
  fountain: 20 * 1024 * 1024,
  txt: 20 * 1024 * 1024,
  md: 20 * 1024 * 1024,
  docx: 50 * 1024 * 1024,
  pdf: PDF_LIMITS.bytes,
};

/** Elements kept by an import (a larger script is refused, like FDX_LIMITS.paragraphs). */
export const IMPORT_MAX_BLOCKS = 200_000;
/** Characters of one element. */
export const IMPORT_MAX_CHARS = 200_000;

export class ImportError extends Error {}

export interface ImportSource {
  name: string;
  bytes: Uint8Array;
}

export interface ImportDeps {
  /** pdf.js behind a lazy import (main.ts); absent = PDF can't be read here. */
  pdfPages?: (bytes: Uint8Array) => Promise<PdfPage[]>;
}

export interface ImportResult {
  format: ImportFormat;
  meta: Partial<TitleMeta>;
  blocks: Block[];
  sceneLock: SceneLock | null;
  /** What the preview tells the user (unknown types, dropped page lines …). */
  notes: string[];
  /** Read by its layout (indentation), not as Fountain. */
  layout: boolean;
  /** The user may switch between the Fountain and the layout reading (plain text, flat Word). */
  modes: boolean;
  /** Revision sets marked in an FDX (#301), else null. */
  revisions: RevisionState | null;
  /** Fountain notes `[[ ]]` (#301) and the ScriptNotes of an FDX (#601) with their element. */
  scriptNotes: ImportedNote[];
  /** Formatting of the text (#353, D-175): FDX runs, Fountain emphasis, a Word document's runs. */
  textMarks?: TextMark[];
  /** The format template an FDX's element settings are exactly (#356, D-178); none = a film. */
  template?: StoredFormat;
}

const ext = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v);

/** The format of a file: by its content where it says (PDF, ZIP, FDX), else by its extension. Null = not a script. */
export function importFormat(name: string, bytes: Uint8Array): ImportFormat | null {
  const e = ext(name);
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'; // %PDF-
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return e === 'docx' || e === 'dotx' ? 'docx' : null;
  if (e === 'pdf' || e === 'docx') return null; // the extension lies: not what it says
  if (e === 'fdx') return 'fdx';
  if (e === 'fountain' || e === 'spmd') return 'fountain';
  if (e === 'md' || e === 'markdown') return 'md';
  if (e === 'txt' || e === 'text' || e === '') {
    const head = new TextDecoder('utf-8').decode(bytes.subarray(0, 2000));
    return looksLikeFdx('', head) ? 'fdx' : 'txt';
  }
  return null;
}

// The text of a text file: one recognition for importing and opening (#509).
export { decodeText } from './textdecode';

// ------------------------------------------------------------------ Markdown

/** Inline Markdown → plain text: links keep their text, images and HTML tags go, emphasis marks go. */
export function mdInline(s: string): string {
  // A very long line stays as it is (the patterns are not for megabytes, G4).
  if (s.length > 5_000) return s;
  const esc: string[] = [];
  let t = s.replace(/\\([\\`*_{}[\]()#+\-.!>~|<])/g, (_, c: string) => `\uE000${esc.push(c) - 1}\uE001`);
  t = t
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, '$1')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replace(/<\/?[A-Za-z][^>]*>/g, '')
    .replace(/(\*{1,3})(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[^\p{L}\p{N}_])(_{1,3})(?=\S)(.+?)(?<=\S)\2(?![\p{L}\p{N}_])/gu, '$1$3')
    .replace(/~~(.+?)~~/g, '$1');
  return t.replace(/\uE000(\d+)\uE001/g, (_, i: string) => esc[Number(i)]);
}

const FRONT_KEYS: Record<string, string> = { title: 'Title', author: 'Author', authors: 'Author', credit: 'Credit', source: 'Source', date: 'Draft date', contact: 'Contact', název: 'Title', autor: 'Author' };

/**
 * Markdown → Fountain text (Fountain is close to Markdown). Front matter (title, author …) → the title
 * page; a heading that is a scene heading → a scene, the first top heading → the title, other headings →
 * action; quotes, lists and rules lose their marks; inline formatting, links and HTML become plain text.
 */
export function markdownToFountain(src: string): string {
  const lines = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const title: string[] = [];
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, j) => j > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) {
      for (const l of lines.slice(1, end)) {
        const m = l.length <= 1000 ? /^\s*([\p{L}][\p{L} ]*?)\s*:\s*(.*)$/u.exec(l) : null;
        const key = m && Object.prototype.hasOwnProperty.call(FRONT_KEYS, m[1].toLowerCase()) ? FRONT_KEYS[m[1].toLowerCase()] : undefined;
        if (key && m![2].trim()) title.push(`${key}: ${m![2].trim().replace(/^["']|["']$/g, '')}`);
      }
      i = end + 1;
    }
  }
  const out: string[] = [];
  let fence: string | null = null;
  let seen = false;
  for (; i < lines.length; i++) {
    const raw = lines[i];
    const f = /^\s*(`{3,}|~{3,})/.exec(raw);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence !== null) {
      out.push(raw);
      continue;
    }
    const h = /^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(raw);
    if (h) {
      // Closing #s by hand (a pattern here was slow on long lines, G4).
      let body = h[2].trimEnd();
      let k = body.length;
      while (k > 0 && body[k - 1] === '#') k--;
      if (k < body.length && (k === 0 || body[k - 1] === ' ' || body[k - 1] === '\t')) body = body.slice(0, k).trimEnd();
      const text = mdInline(body).trim();
      if (!text) continue;
      if (/^(INT|EXT|EST|I\/E|INT\.?\/EXT|EXT\.?\/INT|GAMEPLAY|CINEMATIC)[.\s]/i.test(text)) out.push('', `.${text}`, '');
      else if (h[1] === '#' && !seen && !title.some((t) => t.startsWith('Title:'))) title.unshift(`Title: ${text}`);
      else out.push('', `!${text}`, '');
      seen = true;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(raw)) {
      out.push('');
      continue;
    }
    let t = raw;
    const q = /^ {0,3}>[ ]?(.*)$/.exec(t);
    // A quote loses its mark; "> CUT TO:" and ">centered<" stay Fountain.
    if (q && !/^[^a-z]*:$/u.test(q[1].trim()) && !/<\s*$/.test(q[1])) t = q[1];
    t = t.replace(/^(\s*)[-*+]\s+(?=\S)/, '$1');
    if (t.trim()) seen = true;
    out.push(mdInline(t));
  }
  return (title.length ? `${title.join('\n')}\n\n` : '') + out.join('\n');
}

// ------------------------------------------------------------------ the whole import

/** Elements cleaned and checked against the limits (control characters out; line breaks stay). */
function finish(blocks: Block[]): Block[] {
  if (blocks.length > IMPORT_MAX_BLOCKS) throw new ImportError('Soubor má příliš mnoho odstavců.');
  for (const b of blocks) {
    if (b.text.length > IMPORT_MAX_CHARS) throw new ImportError('Soubor obsahuje příliš dlouhý odstavec.');
    b.text = b.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  }
  return blocks;
}

/**
 * The elements cleaned (finish) with their formatting moved along (a control character out of a text) – or,
 * from a Word document's runs, put onto them (#353).
 */
function finishMarked(blocks: Block[], marks: readonly TextMark[] | undefined, runs?: Run[] | null): { blocks: Block[]; textMarks?: TextMark[] } {
  const before = new Map(blocks.map((b) => [b.id, b.text]));
  finish(blocks);
  const by = groupMarks(marks);
  if (runs) alignRuns(runs, blocks.map((b) => b.text)).forEach((spans, i) => spans.length && by.set(blocks[i].id, tidy([...(by.get(blocks[i].id) ?? []), ...spans], blocks[i].text.length)));
  for (const b of blocks) {
    const was = before.get(b.id);
    const spans = by.get(b.id);
    if (spans && was !== undefined && was !== b.text && !runs) by.set(b.id, shiftMany(spans, was, b.text));
  }
  const textMarks = by.size ? flatMarks(by, blocks) : [];
  return textMarks.length ? { blocks, textMarks } : { blocks };
}

/** Elements by type (preview summary) – every type, also those of #297 (D-153). */
export function countTypes(blocks: Block[]): Record<ElementType, number> {
  const c = Object.fromEntries(ELEMENT_ORDER.map((t) => [t, 0])) as Record<ElementType, number>;
  for (const b of blocks) c[b.type]++;
  return c;
}

const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;

/** Lines of the pages left out of the script: numbers and (MORE) / CONTINUED, then headers with their wording. */
export const pageNotes = (r: LayoutScript): string[] => {
  const n = r.dropped - r.headers;
  return [
    ...(n ? [`${plural(n, 'řádek stránky (číslo strany, MORE, CONTINUED) vynechán', 'řádky stránek (čísla stran, MORE, CONTINUED) vynechány', 'řádků stránek (čísla stran, MORE, CONTINUED) vynecháno')}.`] : []),
    ...(r.headersNote ? [r.headersNote] : []),
  ];
};

/**
 * Reads a script file. `mode` applies to plain text and Word documents without screenplay styles.
 * Throws ImportError with a message for the user (nothing is opened then).
 */
export async function parseImport(src: ImportSource, mode: TextMode = 'auto', deps: ImportDeps = {}): Promise<ImportResult> {
  const format = importFormat(src.name, src.bytes);
  if (!format && /\.(pdf|docx|dotx)$/i.test(src.name)) throw new ImportError(`Soubor „${wellFormed(src.name.slice(-120))}“ není platné ${/pdf$/i.test(src.name) ? 'PDF' : 'dokument Wordu (.docx)'} – je poškozený, nebo má špatnou příponu.`);
  if (!format) throw new ImportError('Tento soubor nejde importovat jako scénář. Podporované formáty: Final Draft (.fdx), Fountain, prostý text (.txt), Markdown (.md), Word (.docx) a PDF.');
  const max = IMPORT_MAX_BYTES[format];
  if (src.bytes.byteLength > max) throw new ImportError(`Soubor je na import příliš velký (víc než ${Math.round(max / (1024 * 1024))} MB).`);
  const longLine = (text: string) => {
    // A line longer than an element may be is refused before anything parses it (G4).
    for (let at = 0, nl = 0; at < text.length; at = nl + 1) {
      nl = text.indexOf('\n', at);
      if (nl < 0) nl = text.length;
      if (nl - at > IMPORT_MAX_CHARS) throw new ImportError('Soubor obsahuje příliš dlouhý řádek.');
    }
  };
  const notes: string[] = [];
  try {
    if (format === 'fdx') {
      const p = parseFdx(decodeText(src.bytes));
      const note = importNote(p);
      if (note) notes.push(note);
      return { format, meta: p.meta, ...finishMarked(p.blocks, p.textMarks), sceneLock: p.sceneLock, notes, layout: false, modes: false, revisions: p.revisions ?? null, scriptNotes: p.scriptNotes ?? [], ...(p.format ? { template: p.format } : {}) };
    }
    if (format === 'pdf') {
      if (!deps.pdfPages) throw new ImportError('PDF tu teď nejde načíst.');
      const pages = await deps.pdfPages(src.bytes);
      const r = layoutToScript(pdfLines(pages));
      if (r.numbersNote) notes.push(r.numbersNote);
      if (!r.blocks.length) throw new ImportError('V PDF není žádný text – je to nejspíš sken (obrázky stránek). Text ze skenu import nerozpozná.');
      notes.push(...pageNotes(r));
      return { format, meta: r.meta, blocks: finish(r.blocks), sceneLock: r.sceneLock, notes, layout: true, modes: false, revisions: null, scriptNotes: [] };
    }
    if (format === 'docx') {
      const d = await readDocx(src.bytes);
      const layout = mode === 'layout' || (mode === 'auto' && d.laidOut);
      if (layout) {
        const r = layoutToScript(d.lines);
        if (r.numbersNote) notes.push(r.numbersNote);
        notes.push(...pageNotes(r));
        return { format, meta: r.meta, ...finishMarked(r.blocks, undefined, d.runs), sceneLock: r.sceneLock, notes, layout, modes: true, revisions: null, scriptNotes: [] };
      }
      // Word's own formatting only (D-175): asterisks in its text stay text.
      const f = parseFountain(d.text, { notes: true, emphasis: false });
      return { format, meta: f.meta, ...finishMarked(f.blocks, undefined, d.runs), sceneLock: null, notes, layout, modes: true, revisions: null, scriptNotes: f.notes };
    }
    const text = decodeText(src.bytes);
    longLine(text);
    if (format === 'md') {
      const f = parseFountain(markdownToFountain(text), { notes: true, emphasis: false });
      return { format, meta: f.meta, ...finishMarked(f.blocks, f.textMarks), sceneLock: null, notes, layout: false, modes: false, revisions: null, scriptNotes: f.notes };
    }
    if (format === 'txt') {
      const lines = textLines(text);
      const layout = mode === 'layout' || (mode === 'auto' && looksLaidOut(lines));
      if (layout) {
        const r = layoutToScript(lines);
        if (r.numbersNote) notes.push(r.numbersNote);
        notes.push(...pageNotes(r));
        return { format, meta: r.meta, blocks: finish(r.blocks), sceneLock: r.sceneLock, notes, layout, modes: true, revisions: null, scriptNotes: [] };
      }
    }
    // Plain text without formatting (D-175); a Fountain file reads its emphasis.
    const f = parseFountain(text, { notes: true, emphasis: format !== 'txt' });
    return { format, meta: f.meta, ...finishMarked(f.blocks, f.textMarks), sceneLock: null, notes, layout: false, modes: format === 'txt', revisions: null, scriptNotes: f.notes };
  } catch (e) {
    if (e instanceof ImportError) throw e;
    if (e instanceof FdxError || e instanceof ZipError) throw new ImportError(e.message);
    // pdf.js: a password, a damaged file.
    const name = (e as { name?: string } | null)?.name;
    if (name === 'PasswordException') throw new ImportError('PDF je chráněné heslem – odemkněte ho v jiném programu a importujte znovu.');
    if (name === 'InvalidPDFException') throw new ImportError('Soubor PDF je poškozený nebo to není PDF.');
    throw new ImportError(`Soubor se nepodařilo přečíst: ${partErrText(e) ?? (e instanceof Error ? e.message : String(e))}`);
  }
}

/** Draft label of notes taken from an imported file (tells them from the team's own notes; no new field). */
export const IMPORTED_NOTE_DRAFT = 'Import ze souboru';

/** What of an import is taken besides the script (the preview's check boxes, #301). */
export interface ImportPick {
  revisions: boolean;
  notes: boolean;
}

/**
 * Revisions and notes of an import added to a new project (before it is validated): revision marks as the
 * file had them, notes as ScriptNotes on their whole element (quote = its start) or on the part the file marks,
 * signed with the note's author, else the writer's name, draft „Import ze souboru“; the tag and the time of an
 * FDX's note (#601), else no tag and now.
 */
export function applyImported(p: Project, extra: { revisions: RevisionState | null; scriptNotes: ImportedNote[] }, pick: ImportPick = { revisions: true, notes: true }, author = getAuthor()): void {
  if (pick.revisions && extra.revisions) p.revisions = extra.revisions;
  // Notes left out: the working notes too (Fountain [[ ]] alone on a line, #341, D-165) – never the whole script.
  if (!pick.notes && p.blocks.some((b) => b.type === 'note')) {
    const kept = p.blocks.filter((b) => b.type !== 'note');
    p.blocks = kept.length ? kept : [{ id: uid(), type: 'action', text: '' }];
  }
  if (pick.notes && extra.scriptNotes.length) {
    const text = new Map(p.blocks.map((b) => [b.id, b.text]));
    const created = new Date().toISOString();
    p.notes = extra.scriptNotes
      .filter((n) => text.has(n.blockId))
      .map((n): ScriptNote => {
        const t = text.get(n.blockId)!;
        // Whole characters only (#614): a part that begins or ends inside an emoji takes all of it.
        const from = Math.min(n.start ?? 0, t.length);
        const start = inPair(t, from) ? from - 1 : from;
        const to = Math.min(n.end ?? t.length, t.length);
        // The start of a long element; a part the file marks as a whole (up to a page of text).
        const quote = clipText(t.slice(start, inPair(t, to) ? to + 1 : to), n.end === undefined ? 500 : 3000);
        return { id: uid(), blockId: n.blockId, start, end: start + quote.length, quote, tag: n.tag ?? '', text: n.text, author: n.author || author || 'Import', created: n.created ?? created, draft: IMPORTED_NOTE_DRAFT, resolved: false, replies: [] };
      });
  }
}

/**
 * The imported script as a new project – through the one validation path (normalizeProject, D-122).
 * Empty: one empty action, as a new project has.
 */
export function importedProject(r: ImportResult, pick?: ImportPick, author?: string): Project {
  const p = newProject(r.blocks.length ? r.blocks : undefined);
  p.meta = { ...p.meta, ...r.meta };
  if (r.sceneLock) p.sceneLock = r.sceneLock;
  if (r.textMarks?.length) p.textMarks = r.textMarks;
  if (r.template) p.pageLayout = { ...STANDARD_GEOMETRY, format: r.template }; // an FDX's format template (#356)
  applyImported(p, r, pick, author);
  return normalizeProject(JSON.parse(JSON.stringify(p)));
}
