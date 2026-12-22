/**
 * Options of the script export dialog (#335, D-162): the format, the PDF options, the watermark, the
 * page range, the paper of this export and the named presets. Everything here is pure – the dialog
 * (exportdialog.ts) reads and writes the device's storage through these functions.
 *
 * The options and presets live only on this device (localStorage), never in the project or the cloud;
 * a stray stored value is always read through `cleanExportOptions`, so it can never break an export.
 */
import type { PrintOptions } from './print';
import type { PageSize } from './types';

export type ExportFormat = 'pdf' | 'fdx' | 'fountain' | 'txt';
/** The paper of this export only (D-162 Q1): the project's own size is never changed. */
export type PaperChoice = 'project' | 'a4' | 'letter';

export interface ExportOptions extends Omit<PrintOptions, 'watermark' | 'range' | 'paper' | 'inlineNotes'> {
  /** Working notes in the page margin of the PDF (#341, D-165). */
  inlineNotes: boolean;
  format: ExportFormat;
  /** Text of the watermark on every printed page ('' = none). */
  watermark: string;
  /** The pages to export as the writer typed them („1-5, 8, 12-“; '' = all). */
  pages: string;
  paper: PaperChoice;
  /** Plain text: pages with numbers and (MORE) / (CONT'D) like the PDF; false = one continuous text. */
  paginated: boolean;
  /** Highlights of the text in the PDF (#353, D-175); off by default. */
  highlight: boolean;
}

export const FORMATS: { id: ExportFormat; label: string; ext: string }[] = [
  { id: 'pdf', label: 'PDF / tisk', ext: 'pdf' },
  { id: 'fdx', label: 'Final Draft (.fdx)', ext: 'fdx' },
  { id: 'fountain', label: 'Fountain (.fountain)', ext: 'fountain' },
  { id: 'txt', label: 'Prostý text (.txt)', ext: 'txt' },
];

/** print.ts imports this module (the page range): its DEFAULT_PRINT is repeated here, not imported (tests compare). */
export const DEFAULT_EXPORT: Readonly<ExportOptions> = {
  format: 'pdf',
  titlePage: true,
  intro: true,
  sceneNumbers: false,
  revisions: 'stripe',
  onlyRevised: false,
  notes: 'hide',
  colors: false,
  sources: false,
  alts: false,
  inlineNotes: false,
  watermark: '',
  pages: '',
  paper: 'project',
  paginated: true,
  highlight: false,
};

/** Limits of what the writer types (a watermark is a short word or name; a preset name a label). */
export const WATERMARK_MAX = 60;
export const PRESET_NAME_MAX = 60;
export const PRESETS_MAX = 50;
const PAGES_MAX = 200;
/** The highest page number a range may name (a script has far fewer). */
const PAGE_LIMIT = 99999;

/** One line of printable text: no control or invisible format characters, single spaces, trimmed. */
function cleanLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return [...v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('').trim();
}

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

/**
 * Stored options (any JSON – an older app's `aidraft.print` too) as valid export options: unknown fields
 * dropped, every known one checked, a missing or wrong one = the default.
 */
export function cleanExportOptions(raw: unknown): ExportOptions {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_EXPORT;
  return {
    format: pick(r.format, ['pdf', 'fdx', 'fountain', 'txt'] as const, d.format),
    titlePage: bool(r.titlePage, d.titlePage),
    intro: bool(r.intro, d.intro),
    sceneNumbers: bool(r.sceneNumbers, d.sceneNumbers),
    revisions: pick(r.revisions, ['stripe', 'page', 'off'] as const, d.revisions),
    onlyRevised: bool(r.onlyRevised, d.onlyRevised),
    notes: pick(r.notes, ['hide', 'appendix', 'only'] as const, d.notes),
    colors: bool(r.colors, d.colors),
    sources: bool(r.sources, d.sources),
    alts: bool(r.alts, d.alts),
    inlineNotes: bool(r.inlineNotes, d.inlineNotes),
    watermark: cleanLine(r.watermark, WATERMARK_MAX),
    pages: cleanLine(r.pages, PAGES_MAX),
    paper: pick(r.paper, ['project', 'a4', 'letter'] as const, d.paper),
    paginated: bool(r.paginated, d.paginated),
    highlight: bool(r.highlight, d.highlight),
  };
}

// ------------------------------------------------------------------ page range

/** Inclusive page intervals; `to` = Infinity for „12-“ (to the end). */
export type PageRange = { from: number; to: number }[];

export type RangeResult = { ok: true; range: PageRange | null } | { ok: false; error: string };

/**
 * Parses a page range („1-5, 8, 12-“, also „-3“, en/em dashes, semicolons): null = all pages.
 * Errors are messages for the writer, in Czech.
 */
export function parsePageRange(text: string): RangeResult {
  const s = text.replace(/[–—−]/g, '-').trim();
  if (!s) return { ok: true, range: null };
  const range: PageRange = [];
  for (const raw of s.split(/[,;]/)) {
    // Spaces only around the dash („1 - 5“); „5 8“ is no page number.
    const part = raw.trim().replace(/\s*-\s*/g, '-');
    if (!part) continue;
    const m = /^(\d{1,6})?(-)?(\d{1,6})?$/.exec(part);
    if (!m || (!m[1] && !m[3])) return { ok: false, error: `„${raw.trim()}“ není číslo strany ani rozsah (např. 1-5, 8, 12-).` };
    const from = m[1] ? Number(m[1]) : 1;
    const to = m[2] ? (m[3] ? Number(m[3]) : Infinity) : from;
    if (from < 1 || (to !== Infinity && to < 1)) return { ok: false, error: 'Strany se číslují od 1.' };
    if (from > PAGE_LIMIT || (to !== Infinity && to > PAGE_LIMIT)) return { ok: false, error: `Číslo strany je příliš velké (nejvýš ${PAGE_LIMIT}).` };
    if (to < from) return { ok: false, error: `V rozsahu „${raw.trim()}“ je konec před začátkem.` };
    range.push({ from, to });
  }
  return range.length ? { ok: true, range } : { ok: true, range: null };
}

/** The paper the export lays out on: a choice of its own only for PDF – the other formats the project's (D-162). */
export const exportPaper = (o: Pick<ExportOptions, 'format' | 'paper'>, own: PageSize): PageSize => (o.format === 'pdf' && o.paper !== 'project' ? o.paper : own);

/**
 * Does the export use the page range? PDF and paginated text – not the PDF of the notes only, Final Draft,
 * Fountain or continuous text.
 */
export const usesPageRange = (o: Pick<ExportOptions, 'format' | 'paginated' | 'notes'>): boolean =>
  (o.format === 'pdf' && o.notes !== 'only') || (o.format === 'txt' && o.paginated);

/** Is page `n` (1-based) in the range (null = all)? */
export const inPageRange = (range: PageRange | null, n: number): boolean => !range || range.some((r) => n >= r.from && n <= r.to);

/** Every part of the range starts within the pages 1…count (a part past the end is a mistake, D-162). */
export const rangeWithin = (range: PageRange | null, count: number): boolean => !range || range.every((r) => r.from <= count);

// ------------------------------------------------------------------ presets

export interface ExportPreset {
  name: string;
  opts: ExportOptions;
}

/** A name as stored and compared: one clean line; names are unique regardless of case. */
export const presetName = (v: unknown): string => cleanLine(v, PRESET_NAME_MAX);
const sameName = (a: string, b: string) => a.localeCompare(b, 'cs', { sensitivity: 'accent' }) === 0;

/** Stored presets (any JSON) as a valid list: named, unique names, at most PRESETS_MAX, options cleaned. */
export function cleanPresets(raw: unknown): ExportPreset[] {
  const out: ExportPreset[] = [];
  if (!Array.isArray(raw)) return out;
  for (const x of raw) {
    if (out.length >= PRESETS_MAX) break;
    const r = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
    const name = presetName(r?.name);
    if (!name || out.some((p) => sameName(p.name, name))) continue;
    out.push({ name, opts: cleanExportOptions(r?.opts) });
  }
  return out;
}

/** Adds a preset or replaces the one of the same name (kept in its place); new ones sorted by name. */
export function savePreset(list: readonly ExportPreset[], name: string, opts: ExportOptions): { list: ExportPreset[]; error?: string } {
  const n = presetName(name);
  if (!n) return { list: [...list], error: 'Zadejte název předvolby.' };
  const i = list.findIndex((p) => sameName(p.name, n));
  const preset = { name: n, opts: cleanExportOptions(opts) };
  if (i >= 0) return { list: list.map((p, j) => (j === i ? preset : p)) };
  if (list.length >= PRESETS_MAX) return { list: [...list], error: `Předvoleb může být nejvýš ${PRESETS_MAX}; nejdřív některou smažte.` };
  return { list: [...list, preset].sort((a, b) => a.name.localeCompare(b.name, 'cs')) };
}

export const deletePreset = (list: readonly ExportPreset[], name: string): ExportPreset[] => list.filter((p) => !sameName(p.name, name));

export const findPreset = (list: readonly ExportPreset[], name: string): ExportPreset | undefined => list.find((p) => sameName(p.name, name));
