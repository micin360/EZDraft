/**
 * Translation mode (#360, D-181): the script's paragraphs translated by hand into one or more languages, kept in
 * the project (`translations`) by the paragraph's id. Pure logic (no DOM), testable in Node.
 *
 * A translation remembers a fingerprint of the original it was made from (`h`): when the original changes
 * later, the translation is shown as „Originál změněn“ until it is edited or marked current. Translations of a
 * deleted paragraph stay (Zpět of the deletion brings the paragraph back with them) – they are only not shown.
 * A missing section is UNKNOWN (an older file): nothing is deleted on its behalf; the first change creates it and
 * marks it partial (translationsPartial) until the shared document's translations are applied.
 *
 * History (as research's, D-149 / D-140): translations are flattened into entries, a step remembers only the
 * ones it changed; undo / redo is all or nothing – an entry a collaborator changed meanwhile skips the step.
 */
import { cleanTranslation, isLangTag, isNote, trId, TRANSLATION_TEXT_MAX, TRANSLATIONS_MAX, TRANSLATIONS_TEXT_TOTAL, translationsPartial, type Block, type Project, type Translation } from './types';
import { isOmittedHeading } from './scenes';
import { STYLE_KINDS } from './textmarks';
import { stableStringify } from './cloud/engine';
import { noteDone, rebaseJson } from './undorebase';
import { stripInvisible, clipText } from './shorttext';
import { shortcutLetter } from './keys';
import { baseLang, systemSpellcheck } from './spell/system';

/** Shortcuts (tooltips, the File menu, the palette). */
export const TR_KEYS = {
  open: 'Alt+0',
  next: 'Ctrl+Enter',
  done: 'Ctrl+Shift+Enter',
  editor: 'Alt+Enter',
} as const;

/** The languages offered for a translation, by their Czech names (BCP 47 tags; a newer app's tag is kept). */
export const TR_LANGS: readonly { id: string; label: string }[] = [
  { id: 'en', label: 'angličtina' },
  { id: 'en-GB', label: 'angličtina (britská)' },
  { id: 'cs', label: 'čeština' },
  { id: 'sk', label: 'slovenština' },
  { id: 'de', label: 'němčina' },
  { id: 'fr', label: 'francouzština' },
  { id: 'es', label: 'španělština' },
  { id: 'it', label: 'italština' },
  { id: 'pl', label: 'polština' },
  { id: 'pt', label: 'portugalština' },
  { id: 'pt-BR', label: 'portugalština (brazilská)' },
  { id: 'nl', label: 'nizozemština' },
  { id: 'da', label: 'dánština' },
  { id: 'sv', label: 'švédština' },
  { id: 'nb', label: 'norština' },
  { id: 'fi', label: 'finština' },
  { id: 'et', label: 'estonština' },
  { id: 'lv', label: 'lotyština' },
  { id: 'lt', label: 'litevština' },
  { id: 'hu', label: 'maďarština' },
  { id: 'ro', label: 'rumunština' },
  { id: 'bg', label: 'bulharština' },
  { id: 'sl', label: 'slovinština' },
  { id: 'hr', label: 'chorvatština' },
  { id: 'sr', label: 'srbština' },
  { id: 'uk', label: 'ukrajinština' },
  { id: 'ru', label: 'ruština' },
  { id: 'el', label: 'řečtina' },
  { id: 'tr', label: 'turečtina' },
  { id: 'he', label: 'hebrejština' },
  { id: 'ar', label: 'arabština' },
  { id: 'zh', label: 'čínština' },
  { id: 'ja', label: 'japonština' },
  { id: 'ko', label: 'korejština' },
];

/** A language's Czech name (an unknown tag as it is). */
export const langLabel = (l: string): string => TR_LANGS.find((x) => x.id === l)?.label ?? l;

/**
 * Whether the translation field may use the device's spelling check (#506): it checks in the device's one
 * language whatever the field's `lang` says (src/spell/system.ts) – only a translation into that language is
 * checked; into another one it is off (a Czech check over a German or English text marks right words as wrong).
 * `device` = the device check's language (`deviceSpellLang()`).
 */
export const trSpellcheck = (lang: string, device: string): boolean => systemSpellcheck(lang, device);

/** Why the translation field has no spelling check (#506) – shown above the fields. */
export function trSpellOff(lang: string, device: string): string {
  const d = baseLang(device);
  const why = d ? `kontrola pravopisu tohoto zařízení je v jazyce ${langLabel(d)} a správný text v jazyce ${langLabel(lang)} by označila jako chybný` : `jazyk kontroly pravopisu tohoto zařízení nejde zjistit a kontrola v jiném jazyce by správný text označila jako chybný`;
  return `Kontrola pravopisu je v polích překladu vypnutá: ${why}. Kontroluje se jen překlad do jazyka zařízení (jazyk zobrazení systému).`;
}

/** Right-to-left scripts (the translation field's direction). */
export const isRtl = (l: string): boolean => /^(he|ar|fa|ur)(-|$)/.test(l);

/** A short fingerprint of an original's text (FNV-1a, 32 bits, base 36) – invisible characters do not count. */
export function fingerprint(text: string): string {
  const t = stripInvisible(text).trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

const EMPTY: readonly Translation[] = Object.freeze([]) as readonly Translation[];

/** The project's translations; none (read-only) when unknown. */
export const translationsOf = (p: Pick<Project, 'translations'>): readonly Translation[] => p.translations ?? EMPTY;

/** The project's translations, made known when they were unknown (an older file). */
export function ensureTranslations(p: Project): Translation[] {
  if (!p.translations) {
    p.translations = [];
    translationsPartial.add(p);
  }
  return p.translations;
}

/** The translations into one language by paragraph id. */
export function trMap(p: Pick<Project, 'translations'>, l: string): Map<string, Translation> {
  const out = new Map<string, Translation>();
  for (const t of translationsOf(p)) if (t.l === l) out.set(t.b, t);
  return out;
}

/** The languages the project has translations in, the most translated first (ties by name). */
export function langsOf(p: Pick<Project, 'translations'>): string[] {
  const n = new Map<string, number>();
  for (const t of translationsOf(p)) if (t.text.trim()) n.set(t.l, (n.get(t.l) ?? 0) + 1);
  return [...n.keys()].sort((a, b) => n.get(b)! - n.get(a)! || langLabel(a).localeCompare(langLabel(b), 'cs'));
}

/** Whether a paragraph is translated: a script paragraph with text (a working note is no text of the script). */
/**
 * Whether a paragraph is translated: a script paragraph with text – not a working note (no text of the script)
 * nor an omitted scene's OMITTED heading (the exports must still know it, #355).
 */
export const translatable = (b: Pick<Block, 'type' | 'text'>): boolean => !isNote(b) && !isOmittedHeading(b) && !!stripInvisible(b.text).trim();

export type RowState = 'none' | 'done' | 'stale';

/** One row of the side-by-side view: a paragraph of the script and its translation. */
export interface TrRow {
  block: Block;
  /** Index of the paragraph in the script. */
  index: number;
  tr?: Translation;
  state: RowState;
}

/** A translation's state against its original now. */
export function stateOf(block: Pick<Block, 'text'>, tr: Translation | undefined): RowState {
  if (!tr || !tr.text.trim()) return 'none';
  return tr.h !== undefined && tr.h !== fingerprint(block.text) ? 'stale' : 'done';
}

export type TrFilter = 'all' | 'todo' | 'stale';

/**
 * The rows of the view for a language, in the script's order: every translatable paragraph (`todo` = without a
 * translation or with a changed original, `stale` = only those with a changed original).
 */
export function trRows(p: Pick<Project, 'translations' | 'blocks'>, l: string, filter: TrFilter = 'all'): TrRow[] {
  const map = trMap(p, l);
  const out: TrRow[] = [];
  p.blocks.forEach((block, index) => {
    if (!translatable(block)) return;
    const tr = map.get(block.id);
    const state = stateOf(block, tr);
    if (filter === 'todo' && state === 'done') return;
    if (filter === 'stale' && state !== 'stale') return;
    out.push({ block, index, tr, state });
  });
  return out;
}

/** How far a language is: translated paragraphs, of them with a changed original, and all translatable ones. */
export function progress(p: Pick<Project, 'translations' | 'blocks'>, l: string): { done: number; stale: number; total: number } {
  let done = 0;
  let stale = 0;
  let total = 0;
  const map = trMap(p, l);
  for (const b of p.blocks) {
    if (!translatable(b)) continue;
    total++;
    const s = stateOf(b, map.get(b.id));
    if (s !== 'none') done++;
    if (s === 'stale') stale++;
  }
  return { done, stale, total };
}

/** The text of a translation as kept: no invisible characters, within the limit (lines kept). */
const cleanText = (text: string): string => clipText(stripInvisible(text), TRANSLATION_TEXT_MAX);

/** Said when a translation can't be kept: the project has too many translations. */
export const TR_FULL_MSG = `Překlady projektu mají dohromady příliš mnoho textu (nejvýš ${TRANSLATIONS_MAX.toLocaleString('cs')} odstavců a ${TRANSLATIONS_TEXT_TOTAL.toLocaleString('cs')} znaků) – překlad se neuložil. Smažte nejdřív překlad jazyka, který už nepotřebujete.`;

/**
 * A paragraph's translation set (made from the original `block.text` – the one the translator sees); an empty
 * text removes it. False = no change (the same text, a language that is no language, a paragraph id no
 * translation can be kept for); 'full' = refused, the project has too many translations (TR_FULL_MSG).
 */
export function setTranslation(p: Project, l: string, block: Pick<Block, 'id' | 'text'>, text: string): boolean | 'full' {
  // Only what reading keeps (a valid language, a paragraph id within the limits) – never a record lost on reopening.
  if (!cleanTranslation({ b: block.id, l, text: '' })) return false;
  const t = cleanText(text);
  const id = trId(l, block.id);
  const list = p.translations;
  const i = list ? list.findIndex((x) => x.id === id) : -1;
  if (!t.trim()) {
    if (i < 0) return false;
    list!.splice(i, 1);
    return true;
  }
  const h = fingerprint(block.text);
  if (i >= 0 && list![i].text === t && list![i].h === h) return false;
  const grows = t.length - (i >= 0 ? list![i].text.length : 0);
  if ((i < 0 && translationsOf(p).length >= TRANSLATIONS_MAX) || (grows > 0 && translationsOf(p).reduce((n, x) => n + x.text.length, grows) > TRANSLATIONS_TEXT_TOTAL)) return 'full';
  const rec: Translation = { id, b: block.id, l, text: t, h };
  if (i >= 0) list![i] = rec;
  else ensureTranslations(p).push(rec);
  return true;
}

/** A translation marked as made from the original as it is now („Hotovo“ on a changed original); false = nothing to mark. */
export function markCurrent(p: Project, l: string, block: Pick<Block, 'id' | 'text'>): boolean {
  const rec = p.translations?.find((x) => x.id === trId(l, block.id));
  const h = fingerprint(block.text);
  if (!rec || rec.h === h) return false;
  rec.h = h;
  return true;
}

/** The record ids of every translation into a language. */
export const langIds = (p: Pick<Project, 'translations'>, l: string): string[] => translationsOf(p).filter((t) => t.l === l).map((t) => t.id);

/** Every translation into a language removed (also those of deleted paragraphs); how many. */
export function deleteLang(p: Project, l: string): number {
  const list = p.translations;
  if (!list) return 0;
  const keep = list.filter((t) => t.l !== l);
  const n = list.length - keep.length;
  if (n) p.translations = keep;
  return n;
}

/**
 * The project as its translation into a language (the exports and the print): every paragraph with a
 * translation takes its text, the others stay in the original. Formatting of a translated paragraph does not
 * fit its text – it is left out there. The project itself never changes.
 */
export function translatedProject(p: Project, l: string): Project {
  const map = trMap(p, l);
  const done = new Set<string>();
  const blocks = p.blocks.map((b) => {
    const t = map.get(b.id);
    if (!t || !t.text.trim() || !translatable(b)) return b;
    done.add(b.id);
    return { ...b, text: t.text };
  });
  const out: Project = { ...p, blocks };
  const len = new Map(blocks.map((b) => [b.id, b.text.length]));
  // Formatting and highlights of a translated paragraph do not fit its text: left out. A footnote is content –
  // kept, after the translated paragraph's last character (its text stays as written).
  if (p.textMarks) {
    const style = new Set<string>([...STYLE_KINDS, 'highlight']);
    out.textMarks = p.textMarks.flatMap((m) => {
      if (!done.has(m.blockId)) return [m];
      if (style.has(m.kind)) return [];
      const n = len.get(m.blockId) ?? 0;
      return n ? [{ ...m, start: n - 1, end: n }] : [];
    });
  }
  // Revision marks are ranges of the original's text: a translated paragraph is marked as a whole with its
  // latest revision (the margin's star stays), never with ranges pointing into another text.
  const marks = p.revisions?.marks;
  if (marks) {
    const order = new Map(p.revisions.list.map((r, i) => [r.id, i]));
    let next: typeof marks | null = null;
    for (const id of done) {
      const r = marks[id];
      if (!r) continue;
      next ??= { ...marks };
      const rev = r.m.reduce<string | null>((best, x) => (best === null || (order.get(x[2]) ?? -1) > (order.get(best) ?? -1) ? x[2] : best), null);
      next[id] = { ...r, m: rev === null ? [] : [[0, len.get(id) ?? 0, rev]] };
    }
    if (next) out.revisions = { ...p.revisions, marks: next };
  }
  return out;
}

// ------------------------------------------------------------------ keys and the language shown

export type TrCommand = 'next' | 'done' | 'undo' | 'redo' | 'editor' | 'export';

/** Which command of the workspace a key press is (null = not ours). Pure: tested in Node. */
export function trKey(e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean }): TrCommand | null {
  if (e.isComposing) return null;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey) {
    // Z / Y by the letter the layout types (D-134); never with Alt / AltGr.
    const l = shortcutLetter({ key: e.key, code: e.code ?? '' });
    if (l === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (l === 'y' && !e.shiftKey) return 'redo';
    if (e.key === 'Enter') return e.shiftKey ? 'done' : 'next';
  }
  if (e.altKey && !mod && !e.shiftKey && e.key === 'Enter') return 'editor';
  return null;
}

/** The language a project's view starts in: the remembered one, else one with translations, else English (Czech for an English script). */
export function startLang(p: Pick<Project, 'translations'>, source: string, remembered: string | null): string {
  if (remembered && TR_LANGS.some((l) => l.id === remembered) && remembered !== source) return remembered;
  const had = langsOf(p).find((l) => l !== source);
  if (had) return had;
  return source === 'en' ? 'cs' : 'en';
}

// ------------------------------------------------------------------ history (Zpět / Znovu)

/** key -> value: `tr:<id>` (JSON). */
export type TrEntries = Map<string, string>;
type Change = Map<string, string | undefined>;
export interface TrStep {
  before: Change;
  after: Change;
}

/** The entries of the translations (all, or only those with the given record ids – one edit's, fast while typing). */
export function trEntries(p: Pick<Project, 'translations'>, ids?: Iterable<string>): TrEntries {
  const e: TrEntries = new Map();
  const only = ids ? new Set(ids) : null;
  for (const t of translationsOf(p)) if (!only || only.has(t.id)) e.set(`tr:${t.id}`, stableStringify(t));
  return e;
}

export function diffTr(a: TrEntries, b: TrEntries): TrStep | null {
  const before: Change = new Map();
  const after: Change = new Map();
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) === b.get(k)) continue;
    before.set(k, a.get(k));
    after.set(k, b.get(k));
  }
  return before.size ? { before, after } : null;
}

/**
 * Undoes / redoes a step on the project as it is now – all or nothing (D-140): when any of its translations was
 * changed at the same place meanwhile (a collaborator), nothing is done and false is returned. One changed elsewhere
 * keeps their change (D-278).
 */
export function applyTrStep(p: Project, step: TrStep, dir: 'undo' | 'redo'): boolean {
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const cur = trEntries(p, [...from.keys()].map((k) => k.slice(3)));
  const set: Change = new Map();
  for (const [k, want] of to) {
    const v = cur.get(k) === from.get(k) ? want : rebaseJson(from.get(k), want, cur.get(k), { text: TRANSLATION_TEXT_MAX });
    if (v === null) return false;
    set.set(k, v);
  }
  // Somebody did the same already: nothing to do.
  if ([...set].every(([k, v]) => cur.get(k) === v)) return false;
  noteDone(from, to, cur, set, /^tr:/);
  const list = ensureTranslations(p);
  const index = new Map<string, number>(list.map((t, i) => [`tr:${t.id}`, i]));
  const remove = new Set<string>();
  for (const [k, want] of set) {
    if (want === undefined) {
      remove.add(k);
      continue;
    }
    const t = JSON.parse(want) as Translation;
    const i = index.get(k);
    if (i === undefined) list.push(t);
    else list[i] = t;
  }
  if (remove.size) p.translations = list.filter((t) => !remove.has(`tr:${t.id}`));
  return true;
}

interface HistStep extends TrStep {
  group?: string;
  at: number;
}
const GROUP_MS = 1500;
const LIMIT = 200;

/** Zpět / Znovu of the Překlad workspace (one per project; cleared when another project is loaded). */
export class TrHistory {
  private undoStack: HistStep[] = [];
  private redoStack: HistStep[] = [];
  constructor(private clock: () => number = () => Date.now()) {}

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  /**
   * After an edit: `before` / `after` = the entries of the records it touched, before and after it (trEntries with
   * the same ids). `group`: typing into one field that may join the last step.
   */
  record(before: TrEntries, after: TrEntries, group?: string): TrStep | null {
    const d = diffTr(before, after);
    if (!d) return null;
    const now = this.clock();
    const top = this.undoStack[this.undoStack.length - 1];
    this.redoStack = [];
    const joins = !!group && !!top && top.group === group && now - top.at < GROUP_MS && [...d.before].every(([k, v]) => !top.after.has(k) || top.after.get(k) === v);
    if (joins && top) {
      for (const [k, v] of d.before) if (!top.before.has(k)) top.before.set(k, v);
      for (const [k, v] of d.after) top.after.set(k, v);
      top.at = now;
      return top;
    }
    const step: HistStep = { ...d, group, at: now };
    this.undoStack.push(step);
    if (this.undoStack.length > LIMIT) this.undoStack.shift();
    return step;
  }

  /** Typing ends its step (leaving the field, another project's data applied). */
  seal() {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) top.group = undefined;
  }

  undo(p: Project): 'ok' | 'skipped' | 'none' {
    const s = this.undoStack.pop();
    if (!s) return 'none';
    if (!applyTrStep(p, s, 'undo')) return 'skipped';
    this.redoStack.push({ ...s, group: undefined });
    return 'ok';
  }

  redo(p: Project): 'ok' | 'skipped' | 'none' {
    const s = this.redoStack.pop();
    if (!s) return 'none';
    if (!applyTrStep(p, s, 'redo')) return 'skipped';
    this.undoStack.push({ ...s, group: undefined });
    return 'ok';
  }
}
