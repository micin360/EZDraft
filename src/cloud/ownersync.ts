/**
 * The owner's file and the shared project (F6b, D-066): what changed since this device last saw both
 * the same, decided by content – never by time.
 *
 * - `synced:<pid>` (IndexedDB): the work print of the content last verified to be the same in the
 *   project's location and in the shared copy on this device (`y:<uid>:<pid>`), with that location.
 * - `wrote:<location>`: the work print of what this device last wrote to a location (a save, a queued
 *   Drive save, an upload). A file that differs from it came from elsewhere (another device, a backup).
 */
import { hash53 } from '../conflicts';
import { linesBeforeJoin, type Block, type Project } from '../types';
import { groupMarks, spansKey, tidy } from '../textmarks';
import { CONFLICT_COLLECTIONS, projectEntries, stableStringify, type CanvasCollection } from './engine';
import { imageKey } from '../scriptimages';
import { soundBlock } from '../shorttext';

/**
 * The work print of a project: its shared content without the conflict list (a difference only in the
 * list is never a reason for a copy, D-062). `fill`: canvas collections the file may hold only partly
 * (an older app version) – taken from `shared`, the file's own entries over them (as pushData with
 * keepCanvas: written, never deleted).
 */
export function workPrint(p: Project, fill?: { keep: ReadonlySet<CanvasCollection>; shared: Project }): string {
  return printOf(p, projectEntries(p), fill && { keep: fill.keep, entries: projectEntries(fill.shared) });
}

/** The work print without the places of the marks in the text (#805): each device moves them with the text, one writes them. */
export function placelessPrint(p: Project, fill?: { keep: ReadonlySet<CanvasCollection>; shared: Project }): string {
  const bare = <T extends { start: number; end: number }>(l: readonly T[]) => l.map((x) => ({ ...x, start: 0, end: 0 }));
  const { research: r, bible: b } = p;
  return workPrint({ ...p, notes: bare(p.notes), ...(r ? { research: { ...r, cites: bare(r.cites) } } : {}), bible: b.marks ? { ...b, marks: bare(b.marks) } : b }, fill);
}

/**
 * The work print as an app before one list of story lines took it (D-132): the lines and the plot lines as
 * that app had them before the join. Null = not a project read from such an app's data (or its lines
 * changed since) – there is nothing older to compare with.
 */
export function workPrintBefore(p: Project, fill?: { keep: ReadonlySet<CanvasCollection>; shared: Project }): string | null {
  const own = entriesBefore(p);
  if (!own) return null;
  // The shared canvas filled in as it is (already one list when a newer app wrote it meanwhile).
  return printOf(p, own, fill && { keep: fill.keep, entries: entriesBefore(fill.shared) ?? projectEntries(fill.shared) });
}

function entriesBefore(p: Project): Map<string, string> | null {
  const before = linesBeforeJoin(p.beatBoard);
  if (!before) return null;
  const e = projectEntries({ ...p, beatBoard: { ...p.beatBoard, lanes: before.lanes } });
  e.set('f/plotLines', stableStringify(before.plotLines));
  return e;
}

/**
 * The owner's decision (decideOwner) – also over prints stored before this app joined the story lines
 * (D-132): when the prints of now say „copy“, the same prints as the older app took them decide (the update
 * alone never makes a conflict copy).
 */
export function decideOwnerOf(
  file: Project,
  shared: Project,
  keep: ReadonlySet<CanvasCollection>,
  prints: Pick<Parameters<typeof decideOwner>[0], 'loc' | 'synced' | 'wrote'>,
): OwnerDecision {
  const d = decideOwner({ file: workPrint(file, { keep, shared }), fileOwn: workPrint(file), shared: workPrint(shared), ...prints });
  if (d !== 'copy') return d;
  // Only places of marks differ, or were different when it was synchronised (#805): no reason for a copy.
  const f0 = placelessPrint(file, { keep, shared });
  const s0 = placelessPrint(shared);
  if (f0 === s0) return 'same';
  if (!prints.synced) return d;
  if (prints.synced.rest) {
    const e = decideOwner({ file: f0, fileOwn: workPrint(file), shared: s0, ...prints, synced: { ...prints.synced, print: prints.synced.rest } });
    if (e !== 'copy') return e;
  }
  const f = workPrintBefore(file, { keep, shared });
  const own = workPrintBefore(file);
  if (f === null || own === null) return d;
  // A shared copy a newer app already joined has changed since (it is never the stored print).
  return decideOwner({ file: f, fileOwn: own, shared: workPrintBefore(shared) ?? workPrint(shared), ...prints });
}

/**
 * As decideOwnerOf, also over `loaded` – the work print of the project as it was loaded into this window, or as
 * its live copy was made or left here: when that is the shared state, only what was typed here since differs (e.g. right after editing was taken over from
 * another window, D-203) and goes to the shared project – never into a conflict copy. `rest`: its print without the
 * places of the marks (#805).
 */
export function decideOpened(file: Project, shared: Project, keep: ReadonlySet<CanvasCollection>, prints: Parameters<typeof decideOwnerOf>[3], loaded: string | null, rest?: string | null): OwnerDecision {
  const d = decideOwnerOf(file, shared, keep, prints);
  if (d !== 'copy' || !loaded) return d;
  // What was loaded is what this device wrote and the shared copy has not changed since: typed on as well.
  const onWritten = () => decideOwner({ file: workPrint(file, { keep, shared }), fileOwn: loaded, shared: workPrint(shared), ...prints }) === 'replay';
  if (loaded === workPrint(shared) || onWritten()) return 'replay';
  if (!rest) return d;
  // The same, the places of the marks aside.
  const there = placelessPrint(shared);
  const { synced } = prints;
  const onWrittenRest = () => !!synced?.rest && decideOwner({ file: placelessPrint(file, { keep, shared }), fileOwn: loaded, shared: there, ...prints, synced: { ...synced, print: synced.rest } }) === 'replay';
  return rest === there || onWrittenRest() ? 'replay' : d;
}

function printOf(p: Project, own: Map<string, string>, fill?: { keep: ReadonlySet<CanvasCollection>; entries: Map<string, string> }): string {
  // A dual dialogue's mark (#350), formatting (#353) and an image paragraph's picture (#359, D-177) only when
  // there is some: the prints of projects without them stay as stored.
  const fmt = groupMarks(p.textMarks);
  const fk = (x: Block) => spansKey(tidy(fmt.get(x.id) ?? [], x.text.length));
  // (Texts as the shared document holds them: half of an emoji alone is no difference – #614.)
  const blocks = p.blocks.map(soundBlock).map((x) => [x.id, x.type, x.text, x.synopsis ?? '', x.color ?? '', ...(x.dual === 1 ? [1] : []), ...(fk(x) ? [fk(x)] : []), ...(x.img ? [imageKey(x.img)] : [])]);
  const entries = new Map<string, string>();
  const skip = (k: string) => (CONFLICT_COLLECTIONS as readonly string[]).includes(k.slice(0, k.indexOf('/')));
  if (fill?.keep.size) for (const [k, v] of fill.entries) if (fill.keep.has(k.slice(0, k.indexOf('/')) as CanvasCollection)) entries.set(k, v);
  for (const [k, v] of own) if (!skip(k)) entries.set(k, v);
  const text = stableStringify([blocks, [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);
  return `${hash53(text, 1).toString(36)}.${hash53(text, 2).toString(36)}.${text.length.toString(36)}`;
}

/** A stored print (`synced:` / `wrote:`): the print and where it was taken. */
export interface StoredPrint {
  print: string;
  loc: string;
  /** `wrote:` – how far into the shared document the content goes (#742); none = not known. */
  held?: string;
  /** `synced:` – the print without the places of the marks in the text (#805). */
  rest?: string;
}

/** Reads a stored print row; anything else (missing, unreadable, another shape) = none. */
export function readPrint(row: unknown): StoredPrint | null {
  if (!row || typeof row !== 'object') return null;
  const { content, version, info } = row as { content?: unknown; version?: unknown; info?: { held?: unknown; rest?: unknown } };
  if (typeof content !== 'string' || !content || typeof version !== 'string' || !version) return null;
  return { print: content, loc: version, ...(typeof info?.held === 'string' ? { held: info.held } : {}), ...(typeof info?.rest === 'string' ? { rest: info.rest } : {}) };
}

/**
 * 'same' – the file is the shared state (shown, lists joined); 'show' – only the shared copy changed;
 * 'replay' – only the file changed and it is what this device wrote (its changes go to the shared
 * project); 'copy' – both changed, the file came from elsewhere, or nothing to tell (no print): the file
 * is kept as a conflict copy and the shared state is shown.
 */
export type OwnerDecision = 'same' | 'show' | 'replay' | 'copy';

export function decideOwner(o: {
  /** Print of the file as opened (with the shared canvas filled in, see workPrint). */
  file: string;
  /** Print of the file as it is (compared with what this device wrote). */
  fileOwn: string;
  /** Print of the shared copy on this device. */
  shared: string;
  /** Where the file is now. */
  loc: string | null;
  synced: StoredPrint | null;
  wrote: StoredPrint | null;
}): OwnerDecision {
  if (o.file === o.shared) return 'same';
  // A print taken in another location (Save as, another copy of the file) says nothing about this one.
  const synced = o.synced && o.loc && o.synced.loc === o.loc ? o.synced.print : null;
  if (!synced) return 'copy';
  if (o.file === synced) return 'show';
  if (o.shared === synced) return o.wrote && o.wrote.loc === o.loc && o.wrote.print === o.fileOwn ? 'replay' : 'copy';
  return 'copy';
}
