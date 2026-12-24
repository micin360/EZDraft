/**
 * Paragraph alternates (#346, D-172): further versions of a script paragraph – saved, taken in turn into the
 * script, edited, discarded, made the main one, searched and listed for an export. Pure logic (no DOM),
 * testable in Node.
 *
 * Alternates are a section of the project (`alts`), anchored to a paragraph's id (stable ids, D-159). The
 * script's text is always the active version: pagination, statistics, the schedule and every export see only
 * it. A missing section is UNKNOWN (an older file): nothing is deleted on its behalf; the first change creates
 * it and marks it partial (altsPartial) until the shared document's alternates are applied.
 *
 * Nothing is ever lost by switching: the version taken out of the script becomes an alternate of its own (a
 * new record), the alternate taken in is removed – a collaborator's concurrent edit of it survives the removal
 * (a concurrent write wins over a deletion in the shared document), so it stays as an alternate. Alternates of
 * a deleted paragraph stay („Bez odstavce“) until put back or discarded.
 *
 * History (as research's, D-149): alternates are flattened into entries, a step remembers only the ones it
 * changed. Undo / redo never loses a version: an alternate a collaborator changed meanwhile is kept, the
 * step's version is added next to it (`kept`).
 */
import { ALTS_MAX, ALTS_PER_BLOCK, ALTS_TEXT_TOTAL, ALT_TEXT_MAX, altsPartial, cleanAlt, isNote, uid, type Alt, type Block, type ElementType, type MarkedBlock, type Project } from './types';
import { conflictId, valueHash } from './conflicts';
import { stableStringify } from './cloud/engine';
import { groupMarks, sameSpans, shiftMany, spansRecord, type Span } from './textmarks';
import type { SceneInfo } from './scenes';

/** Shortcuts (tooltips, the File menu, the palette). */
export const ALT_KEYS = { save: 'Ctrl+Shift+L', next: 'Ctrl+Shift+.', prev: 'Ctrl+Shift+,' } as const;

/** What a paragraph is: its type and text (the script's version or an alternate's), with its formatting and footnotes (#359). */
export interface Version {
  type: ElementType;
  text: string;
  fm?: Span[];
}

/** One version of a paragraph as a hash: its type, text, formatting and footnotes. */
export const versionHash = (type: string, text: string, fm: unknown): string => valueHash(stableStringify([type, text, Array.isArray(fm) ? fm : []]));

/**
 * The id of an alternate made from this version of a paragraph: the same one on every device, so the same version put
 * away by two people at once is one alternate (#619). `n` = the next one, when an alternate edited since has it.
 */
export const versionId = (blockId: string, hash: string, n = 0): string => conflictId(['alternate', blockId, hash, n]).replace(/^mc/, 'av');
function freeId(p: Pick<Project, 'alts'>, a: Pick<Alt, 'b' | 'type' | 'text' | 'fm'>): string {
  const hash = versionHash(a.type, a.text, a.fm);
  const ids = new Set(altsOf(p).map((x) => x.id));
  let n = 0;
  while (ids.has(versionId(a.b, hash, n))) n++;
  return versionId(a.b, hash, n);
}

/** An alternate's formatting set from spans over its text (none: removed). */
function setFm(a: Alt | Version | MarkedBlock, fm: readonly Span[] | undefined) {
  const r = spansRecord(fm, a.text.length);
  if (r) a.fm = r;
  else delete a.fm;
}

/** Whether an alternate is this version (its type, text, formatting and footnotes – #359). */
const isVersion = (a: Alt, v: Pick<Version, 'type' | 'text' | 'fm'>): boolean => a.type === v.type && a.text === v.text && sameSpans(a.fm, spansRecord(v.fm, v.text.length));

const EMPTY: readonly Alt[] = Object.freeze([]) as readonly Alt[];

/** The project's alternates; none (read-only) when unknown. */
export const altsOf = (p: Pick<Project, 'alts'>): readonly Alt[] => p.alts ?? EMPTY;

/** The project's alternates, made known when they were unknown (an older file). */
export function ensureAlts(p: Project): Alt[] {
  if (!p.alts) {
    p.alts = [];
    altsPartial.add(p);
  }
  return p.alts;
}

const byOrder = (a: Alt, b: Alt) => a.o - b.o || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The alternates of one paragraph in their order. */
export function altsFor(p: Pick<Project, 'alts'>, blockId: string): Alt[] {
  return altsOf(p).filter((a) => a.b === blockId).sort(byOrder);
}

/** How many alternates each paragraph has. */
export function altCounts(p: Pick<Project, 'alts'>): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of altsOf(p)) out.set(a.b, (out.get(a.b) ?? 0) + 1);
  return out;
}

/** A paragraph too long to become an alternate (it would be cut – never: it is refused, said). */
export const tooLong = (b: Pick<Block, 'text'>): boolean => b.text.length > ALT_TEXT_MAX;
export const TOO_LONG_MSG = `Odstavec je delší než ${ALT_TEXT_MAX.toLocaleString('cs')} znaků – alternativy u něj nejdou uložit ani přepnout.`;

export type SaveResult = { alt: Alt } | { error: string };

/** The script's version of a paragraph saved as a new alternate (the script stays as it is). */
export function saveAsAlt(p: Project, block: MarkedBlock, now = Date.now(), id?: string): SaveResult {
  if (!block.text.trim()) return { error: 'Prázdný odstavec nejde uložit jako alternativu.' };
  // A working note (D-165) is no text of the script: it has no versions.
  if (isNote(block)) return { error: 'Pracovní poznámka alternativy nemá – uložte jako alternativu odstavec scénáře.' };
  if (tooLong(block)) return { error: TOO_LONG_MSG };
  const own = altsFor(p, block.id);
  if (own.some((a) => isVersion(a, block))) return { error: 'Tahle verze odstavce už mezi alternativami je.' };
  if (own.length >= ALTS_PER_BLOCK) return { error: `Odstavec má už ${ALTS_PER_BLOCK} alternativ – nějakou nejdřív zahoďte.` };
  if (altsOf(p).length >= ALTS_MAX) return { error: `Projekt má už ${ALTS_MAX.toLocaleString('cs')} alternativ – nějaké nejdřív zahoďte.` };
  if (altsOf(p).reduce((n, a) => n + a.text.length, block.text.length) > ALTS_TEXT_TOTAL) return { error: 'Alternativy projektu mají dohromady příliš mnoho textu – nějaké nejdřív zahoďte.' };
  const alt: Alt = { id: id ?? '', b: block.id, type: block.type, text: block.text, at: now, o: own.length ? own[own.length - 1].o + 1 : 0 };
  setFm(alt, block.fm);
  alt.id ||= freeId(p, alt);
  ensureAlts(p).push(alt);
  return { alt };
}

/**
 * The alternate `rec` taken into the script: it is removed and the script's version becomes a new alternate at
 * place `o` (never rewriting `rec` – a collaborator editing it at the same time keeps their edit). The version
 * for the script.
 */
function swapIn(p: Project, rec: Alt, block: MarkedBlock, o: number, now: number, id?: string): Version {
  const next: Version = { type: rec.type, text: rec.text };
  setFm(next, rec.fm);
  discardAlt(p, rec.id);
  const out: Alt = { id: id ?? '', b: block.id, type: block.type, text: block.text, at: now, o };
  setFm(out, block.fm);
  // (Among the alternates already – saved before: it is there once.)
  const same = altsFor(p, block.id).find((a) => isVersion(a, out));
  if (same) {
    same.o = o;
    return next;
  }
  out.id ||= freeId(p, out);
  ensureAlts(p).push(out);
  return next;
}

/**
 * The next (1) / previous (-1) alternate taken into the script, round: next = the first alternate becomes the
 * paragraph and the paragraph's version goes last; previous = the last one, the paragraph's version goes
 * first. The new version for the script, or null (no alternate, or the paragraph is too long – tooLong).
 */
export function cycleAlt(p: Project, block: MarkedBlock, dir: 1 | -1, now = Date.now(), id?: string): Version | null {
  const own = altsFor(p, block.id);
  if (!own.length || tooLong(block)) return null;
  const rec = dir === 1 ? own[0] : own[own.length - 1];
  const o = own.length === 1 ? rec.o : dir === 1 ? own[own.length - 1].o + 1 : own[0].o - 1;
  return swapIn(p, rec, block, o, now, id);
}

/** An alternate made the main version: it and the paragraph's version swap places. Null = no such alternate (or too long). */
export function promoteAlt(p: Project, block: MarkedBlock, altId: string, now = Date.now(), id?: string): Version | null {
  const rec = p.alts?.find((a) => a.id === altId && a.b === block.id);
  if (!rec || tooLong(block)) return null;
  return swapIn(p, rec, block, rec.o, now, id);
}

/**
 * An alternate's text edited; false = no such alternate or the same text (see also keepEdit). Its formatting and
 * footnotes move with the edit (#359).
 */
export function updateAltText(p: Project, id: string, text: string): boolean {
  const rec = p.alts?.find((a) => a.id === id);
  const t = text.slice(0, ALT_TEXT_MAX);
  if (!rec || rec.text === t) return false;
  const fm = rec.fm ? shiftMany(rec.fm, rec.text, t) : undefined;
  rec.text = t;
  setFm(rec, fm);
  return true;
}

/**
 * Typing into an alternate that is gone meanwhile (a collaborator took it into the script or discarded it): the
 * text typed becomes a new alternate of the same paragraph – never lost. The new alternate, or null (nothing to keep).
 */
export function keepEdit(p: Project, gone: Pick<Alt, 'b' | 'type'> & Partial<Pick<Alt, 'text' | 'fm'>>, text: string, now = Date.now(), id = uid()): Alt | null {
  if (!text.trim()) return null;
  const t = text.slice(0, ALT_TEXT_MAX);
  // Its formatting and footnotes (#359): as the gone alternate had them, moved with the typing.
  const fm = gone.fm && gone.text !== undefined ? shiftMany(gone.fm, gone.text, t) : undefined;
  const own = altsFor(p, gone.b);
  if (own.some((a) => a.text === t && sameSpans(a.fm, spansRecord(fm, t.length)))) return null;
  const alt: Alt = { id, b: gone.b, type: gone.type, text: t, at: now, o: own.length ? own[own.length - 1].o + 1 : 0 };
  setFm(alt, fm);
  ensureAlts(p).push(alt);
  return alt;
}

/** An alternate discarded; false = no such alternate. */
export function discardAlt(p: Project, id: string): boolean {
  const i = p.alts?.findIndex((a) => a.id === id) ?? -1;
  if (i < 0) return false;
  p.alts!.splice(i, 1);
  return true;
}

/** Alternates whose paragraph is not in the script (deleted) – grouped by paragraph, in their order. */
export function orphanAlts(p: Pick<Project, 'alts'>, blockIds: ReadonlySet<string>): Alt[] {
  const out = altsOf(p).filter((a) => !blockIds.has(a.b));
  const first = new Map<string, number>();
  out.forEach((a, i) => first.has(a.b) || first.set(a.b, i));
  return out.sort((a, b) => first.get(a.b)! - first.get(b.b)! || byOrder(a, b));
}

/**
 * An alternate of a deleted paragraph put back into the script: the paragraph again (its id, so the other
 * alternates of it are back with it) with this version; the alternate is removed. Null = no such alternate,
 * or its paragraph is in the script.
 */
export function restoreOrphan(p: Project, altId: string, blockIds: ReadonlySet<string>): MarkedBlock | null {
  const rec = p.alts?.find((a) => a.id === altId);
  if (!rec || blockIds.has(rec.b)) return null;
  discardAlt(p, altId);
  const out: MarkedBlock = { id: rec.b, type: rec.type, text: rec.text };
  setFm(out, rec.fm);
  return out;
}

/** Lower case without diacritics – for searching. */
const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('cs');

/** Alternates whose text contains the query (without regard to case and diacritics); empty query = all. */
export function searchAlts(p: Pick<Project, 'alts'>, query: string): Alt[] {
  const q = fold(query.trim());
  const list = altsOf(p);
  return q ? list.filter((a) => fold(a.text).includes(q)) : [...list];
}

// ------------------------------------------------------------------ export

/** A paragraph with alternates as an export lists it. */
export interface AltRow {
  blockId: string;
  /** „Scéna 12 – INT. BYT – NOC“ / „Před první scénou“. */
  scene: string;
  /** Page of the paragraph (0 = unknown). */
  page: number;
  main: Version;
  alts: Alt[];
}

/** The paragraphs of the script with alternates, in the script's order (alternates of deleted paragraphs are not part of the script). */
export function altRows(p: Pick<Project, 'alts' | 'blocks'>, scenes: readonly SceneInfo[], pageOf: (blockIndex: number) => number): AltRow[] {
  if (!altsOf(p).length) return [];
  const out: AltRow[] = [];
  p.blocks.forEach((b, i) => {
    const alts = altsFor(p, b.id);
    // A working note (D-165) is no text of the script – never in the export's list.
    if (!alts.length || isNote(b)) return;
    let scene = 'Před první scénou';
    for (const s of scenes) if (s.start <= i) scene = `Scéna ${s.label} – ${s.heading}`;
    out.push({ blockId: b.id, scene, page: pageOf(i), main: { type: b.type, text: b.text }, alts });
  });
  return out;
}

// ------------------------------------------------------------------ history (Zpět / Znovu)

/** key -> value: `alt:<id>` (JSON). */
export type AltEntries = Map<string, string>;
type Change = Map<string, string | undefined>;
export interface AltStep {
  before: Change;
  after: Change;
}

export function altEntries(p: Pick<Project, 'alts'>): AltEntries {
  const e: AltEntries = new Map();
  for (const a of altsOf(p)) e.set(`alt:${a.id}`, stableStringify(a));
  return e;
}

export function diffAlts(a: AltEntries, b: AltEntries): AltStep | null {
  const before: Change = new Map();
  const after: Change = new Map();
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) === b.get(k)) continue;
    before.set(k, a.get(k));
    after.set(k, b.get(k));
  }
  return before.size ? { before, after } : null;
}

const parse = (v: string): Alt | null => {
  try {
    return cleanAlt(JSON.parse(v));
  } catch {
    return null;
  }
};

/**
 * Undoes / redoes a step on the project as it is now. Never loses a version: where an alternate was changed
 * meanwhile (a collaborator), what is there now stays and the step's version is added as an alternate of its
 * own (`kept`); a removal of a changed alternate is left out. 'applied' = exactly the step.
 */
export function applyAltStep(p: Project, step: AltStep, dir: 'undo' | 'redo', newId: () => string = uid): 'applied' | 'kept' {
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const list = ensureAlts(p);
  const index = new Map<string, number>(list.map((a, i) => [`alt:${a.id}`, i]));
  const cur = altEntries(p);
  // A version is its type, text, formatting and footnotes (#359).
  const scriptFm = groupMarks(p.textMarks);
  const has = (a: Alt) =>
    list.some((x) => x.b === a.b && isVersion(x, a)) ||
    add.some((x) => x.b === a.b && isVersion(x, a)) ||
    p.blocks.some((b) => b.id === a.b && isVersion(a, { type: b.type, text: b.text, fm: scriptFm.get(b.id) }));
  let kept = false;
  const remove = new Set<string>();
  const add: Alt[] = [];
  for (const [k, want] of to) {
    const now = cur.get(k);
    if (now === want) continue;
    // (Put away by a collaborator at once too, #619: the same version at another time.)
    const [was, is] = want === undefined && now !== undefined && now !== from.get(k) ? [parse(from.get(k) ?? ''), parse(now)] : [null, null];
    if (now !== from.get(k) && !(was && is && isVersion(is, was))) {
      kept = true;
      // Changed meanwhile: what is there stays; the step's version is added beside it (unless it is a removal).
      if (want === undefined) continue;
      const a = parse(want);
      // Added only when the version is nowhere yet (repeated Zpět / Znovu never piles up copies).
      if (!a || has(a)) continue;
      if (now === undefined) add.push(a);
      else add.push({ ...a, id: newId() });
      continue;
    }
    if (want === undefined) remove.add(k);
    else {
      const a = parse(want);
      if (!a) continue;
      const i = index.get(k);
      if (i === undefined) add.push(a);
      else list[i] = a;
    }
  }
  if (remove.size) p.alts = list.filter((a) => !remove.has(`alt:${a.id}`));
  if (add.length) p.alts!.push(...add);
  return kept ? 'kept' : 'applied';
}
