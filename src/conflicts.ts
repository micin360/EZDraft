/**
 * Merge conflict records (D-036, D-037): ids from the content and the union of two lists.
 *
 * A conflict's state only moves forward (open → resolved → gone). Two lists are combined record by
 * record: the later state wins, content comes from whichever side has it. This is what keeps a
 * resolved conflict resolved when an older file or a device that was offline brings it back.
 */
import { ConflictKind, ConflictPlace, laterState, MergeConflict, normalizeConflicts, Project } from './types';

/** cyrb53 – a small, fast 53-bit string hash (public domain). Not cryptographic; ids only. */
export function hash53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Short hash of a value (e.g. the version chosen when resolving). */
export function valueHash(v: string): string {
  return hash53(v.normalize('NFC')).toString(36);
}

/** Id of a conflict from its parts (NFC, so the same text typed differently gives the same id). */
export function conflictId(parts: unknown[]): string {
  const s = JSON.stringify(parts, (_k, v: unknown) => (typeof v === 'string' ? v.normalize('NFC') : v));
  return 'mc' + hash53(s).toString(36);
}

/**
 * A text / value / image conflict: the two versions sorted, so two devices that find the same conflict
 * (each with the other side as its own) make one record.
 */
export function valueConflictId(kind: ConflictKind, place: ConflictPlace, a: string, b: string): string {
  return conflictId([kind, place.col, place.item, place.field, [a, b].map((x) => x.normalize('NFC')).sort()]);
}

/** A conflict copy of a whole project: the same version kept twice is one record. */
export function copyConflictId(src: 'drive' | 'shared', key: string, version: string): string {
  return conflictId(['copy', src, key, version]);
}

/** Record of a conflict copy of a shared project (the own version kept as its own project). */
export function sharedCopyConflict(pid: string, file: string, copyContent: string): MergeConflict {
  return { id: copyConflictId('shared', pid, valueHash(copyContent)), state: 'open', kind: 'copy', copy: { file, src: 'shared' }, at: new Date().toISOString() };
}

/**
 * Union of two conflict lists: every record of either side; the same id -> the later state, content
 * from the first side that has it. Commutative in the states, idempotent. Undefined when both are empty.
 */
export function unionConflicts(a: MergeConflict[] | undefined, b: MergeConflict[] | undefined): MergeConflict[] | undefined {
  if (!a?.length && !b?.length) return undefined;
  const out = new Map<string, MergeConflict>();
  for (const c of [...(a ?? []), ...(b ?? [])]) {
    const prev = out.get(c.id);
    if (!prev) {
      out.set(c.id, { ...c });
      continue;
    }
    const state = laterState(prev.state, c.state);
    // The same id with different content (found on two devices): the same choice everywhere, in any
    // order – otherwise each device would write its own back on every push.
    const merged: MergeConflict = { ...canonical(prev, c), state };
    if (state === 'resolved') {
      const res = [prev.res, c.res].filter((r): r is NonNullable<MergeConflict['res']> => !!r && Object.keys(r).length > 0);
      if (res.length) merged.res = res.sort((x, y) => (key(x) < key(y) ? -1 : 1))[0];
      else delete merged.res;
    }
    out.set(c.id, merged);
  }
  return normalizeConflicts([...out.values()]);
}

const key = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const contentKey = ({ id: _i, state: _s, res: _r, ...content }: MergeConflict) => key(content);

/**
 * Of two records with the same id: the one with content; both -> the smaller content. The same order
 * as merge3 compares what the shared document stores (deterministic on every device).
 */
export function canonical(a: MergeConflict, b: MergeConflict): MergeConflict {
  const ka = contentKey(a);
  const kb = contentKey(b);
  if (ka === '{}') return kb === '{}' ? (ka <= kb ? a : b) : b;
  if (kb === '{}') return a;
  return ka <= kb ? a : b;
}

/** Adds conflict records to a project (union – nothing already there goes back). */
export function addConflicts(p: Project, add: MergeConflict[]): void {
  const u = unionConflicts(p.mergeConflicts, add);
  if (u) p.mergeConflicts = u;
  else delete p.mergeConflicts;
}

/**
 * The shared list onto the open project (like applySharedBoard): a union, so records the local project
 * has and the shared document doesn't yet are kept (the next push sends them).
 */
export function applySharedConflicts(dst: Project, src: Project): void {
  addConflicts(dst, src.mergeConflicts ?? []);
}

// ------------------------------------------------------------------ markers in text (D-037, D-063)

/**
 * A conflict marker in a text: `⟦druhá verze: …⟧` (also `{{druhá verze: …}}`, any case, NFD).
 * Group 1 / 2: the other version. The ⟦ form never contains ⟧ (formatMarker picks the other form).
 */
const MARKER_SRC = '⟦\\s*druh(?:á|a\\u0301|a)\\s+verze\\s*:\\s*([^⟧]*?)\\s*⟧|\\{\\{\\s*druh(?:á|a\\u0301|a)\\s+verze\\s*:\\s*([\\s\\S]*?)\\s*\\}\\}';
export const markerRe = (): RegExp => new RegExp(MARKER_SRC, 'giu');
/** A marker with the space before it (one token when merging: it stays with its sentence). */
export const markerTokenRe = (): RegExp => new RegExp(`[ \\t]?(?:${MARKER_SRC})`, 'giu');
const MARKER_ONE = new RegExp(`^[ \\t]?(?:${MARKER_SRC})$`, 'iu');

/** Whether a token is one whole marker. */
export function isMarker(t: string): boolean {
  return MARKER_ONE.test(t);
}

/** The markers of a text: where, and the other version each holds. */
export function findMarkers(text: string): { start: number; end: number; other: string }[] {
  const out: { start: number; end: number; other: string }[] = [];
  for (const m of text.matchAll(markerRe())) out.push({ start: m.index!, end: m.index! + m[0].length, other: m[1] ?? m[2] ?? '' });
  return out;
}

/** The other version of one marker token. */
export function markerOther(t: string): string {
  const m = MARKER_ONE.exec(t);
  return m ? (m[1] ?? m[2] ?? '') : '';
}

/** A marker holding `other` (empty = the other side deleted it). */
export function formatMarker(other: string): string {
  if (!other.includes('⟧')) return `⟦druhá verze: ${other}⟧`;
  if (!other.includes('}}') && !other.endsWith('}')) return `{{druhá verze: ${other}}}`;
  return `⟦druhá verze: ${other.replace(/⟧/g, ']')}⟧`; // both brackets in it: only the marker loses one (the record keeps it)
}

/** The text without its markers (and the space before each) – what is printed / exported. */
export function stripMarkers(text: string): string {
  return text.replace(new RegExp(`[ \\t]?(?:${MARKER_SRC})`, 'giu'), '');
}

/** Text compared as the same version (NFC, white space). */
export function sameVersion(a: string, b: string): boolean {
  const n = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
  return n(a) === n(b);
}

/**
 * The project as printed / exported (D-063): markers left out of every longer text – the kept
 * version only. Revision marks of a script element follow its text. The project itself is unchanged.
 */
export function withoutMarkers(p: Project, shift?: (marks: unknown, from: string, to: string) => unknown): Project {
  const has = (t: string | undefined) => !!t && /⟦|\{\{/.test(t) && findMarkers(t).length > 0;
  const out = JSON.parse(JSON.stringify(p)) as Project;
  const strip = (t: string) => stripMarkers(t);
  for (const b of out.blocks) {
    if (has(b.text)) {
      // One marker at a time, so the revision marks move with each removed span.
      let text = b.text;
      for (let m = findMarkers(text)[0]; m; m = findMarkers(text)[0]) {
        const start = m.start > 0 && /[ \t]/.test(text[m.start - 1]) ? m.start - 1 : m.start;
        const next = text.slice(0, start) + text.slice(m.end);
        if (shift && out.revisions.marks[b.id]) {
          const moved = shift(out.revisions.marks[b.id], text, next);
          if (moved) out.revisions.marks[b.id] = moved as never;
          else delete out.revisions.marks[b.id];
        }
        text = next;
      }
      b.text = text;
    }
    if (has(b.synopsis)) b.synopsis = strip(b.synopsis!);
  }
  for (const k of out.beatBoard.beats) {
    if (has(k.text)) k.text = strip(k.text);
    for (const c of k.comments ?? []) if (has(c.text)) c.text = strip(c.text);
  }
  for (const n of out.notes as unknown as { text?: string; replies?: { text?: string }[] }[]) {
    if (has(n.text)) n.text = strip(n.text!);
    for (const r of n.replies ?? []) if (has(r.text)) r.text = strip(r.text!);
  }
  for (const e of out.bible.entities as unknown as { description?: string }[]) if (has(e.description)) e.description = strip(e.description!);
  for (const l of out.bible.links as unknown as { note?: string }[]) if (has(l.note)) l.note = strip(l.note!);
  for (const i of out.budget.items as unknown as { note?: string }[]) if (has(i.note)) i.note = strip(i.note!);
  for (const d of out.schedule.days as unknown as { notes?: string }[]) if (has(d.notes)) d.notes = strip(d.notes!);
  return out;
}
