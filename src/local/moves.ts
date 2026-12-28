/**
 * Where a local project went by a rename (#765): the app may end in the middle of it, and a backup then names a place
 * where the project no longer is. Notes by the old place, written before the disk changes.
 */
import { follows } from '../caps';
import type { Project } from '../types';
import { deleteDocs, getDoc, putDoc } from './db';
import { localLockKey } from './projectlock';

/** One project renamed from the place: where to and what its file held (`rev`). `until`: since then another file is at the old place. */
export interface Move {
  dir: string;
  file: string;
  name: string;
  rev?: Project['rev'];
  /** Its folder and file are being renamed; still here later = the app ended in the middle (#822). */
  going?: boolean;
  /** The old place's folder as it was written then (what is kept by it has that key). */
  was?: string;
  until?: number;
}
const MAX = 20;

/** However the system writes the path (also the long way of Windows). */
export const moveKey = (loc: { dir: string; file: string }) => `move:${localLockKey(loc.dir, loc.file)}`;

/** Oldest first; at most the last one has no `until`. */
export const readMoves = (loc: { dir: string; file: string }): Promise<Move[]> => movesAt(moveKey(loc));
/** … by the note's own key. */
export async function movesAt(key: string): Promise<Move[]> {
  try {
    const list: unknown = JSON.parse((await getDoc(key))?.content ?? '[]');
    return Array.isArray(list) ? (list as Move[]) : [];
  } catch {
    return [];
  }
}

export async function writeMoves(loc: { dir: string; file: string }, list: Move[]): Promise<void> {
  if (list.length) await putDoc({ key: moveKey(loc), content: JSON.stringify(list.slice(-MAX)), version: '' });
  else await deleteDocs(moveKey(loc));
}

/** The rename from the place to `to` has got to its end (#822). */
export async function moveDone(from: { dir: string; file: string }, to: { dir: string; file: string }): Promise<void> {
  const list = await readMoves(from);
  const mine = list.filter((m) => m.going && moveKey(m) === moveKey(to));
  for (const m of mine) delete m.going;
  if (mine.length) await writeMoves(from, list);
}

/** Is `there` surely the very project the note is about (nothing is renamed by itself on a guess, #822)? */
export function surely(there: Project, m: Move): boolean {
  return m.rev?.id ? sameLine(there, m.rev) : !m.until && JSON.stringify(there.rev) === JSON.stringify(m.rev);
}

/** The project a note is about, or a later state of it? */
export function sameLine(there: Project, rev: Project['rev']): boolean {
  if (!rev) return true;
  if (!there.rev) return false;
  return rev.id ? there.rev.id === rev.id || follows({ rev }, there) : there.rev.version >= rev.version;
}

/**
 * A file is at the place now. What was renamed from there is known on only to the backups made before; `there` = the
 * file's content: the same project (back again, or never renamed) makes the note void.
 */
export async function placeTaken(loc: { dir: string; file: string }, there?: Project | null): Promise<void> {
  const list = await readMoves(loc);
  const last = list[list.length - 1];
  if (!last || last.until) return;
  if (there && last.rev && sameLine(there, last.rev)) list.pop();
  else last.until = Date.now();
  await writeMoves(loc, list);
}
