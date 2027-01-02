/**
 * The revision marks of text in the stash (#835: `revmarks/stash:<id>`) when a merge changes that text in the shared document:
 * they are places in it, so they go with its letters. What the merge brought in is not coloured (nor is it in a file merge).
 */
import type * as Y from 'yjs';
import { applyEdit } from '../revisions';
import { orNone, stashRevKey } from '../stash';
import type { BlockRevision } from '../types';
import { stableStringify } from './engine';

const FIELD: Readonly<Record<string, string | undefined>> = { sblk: 'text', stash: 'heading' };

function read<T>(v: unknown): Partial<T> | null {
  if (typeof v !== 'string') return null;
  try {
    const x = JSON.parse(v) as unknown;
    return x && typeof x === 'object' && !Array.isArray(x) ? (x as Partial<T>) : null;
  } catch {
    return null;
  }
}

/** The record `key` of `col` was `was` (what its marks fit) and is `now`. Of the same values every device makes the same. */
export function shiftStashMarks(doc: Y.Doc, col: string, key: string, was: unknown, now: unknown): void {
  const field = FIELD[col];
  if (!field || was === now) return;
  const map = doc.getMap<unknown>('revmarks');
  const br = read<BlockRevision>(map.get(stashRevKey(key)));
  if (!Array.isArray(br?.m)) return;
  const [a, b] = [was, now].map((v) => read<Record<string, unknown>>(v)?.[field]);
  if (typeof a !== 'string' || typeof b !== 'string' || a === b) return;
  const next = stableStringify(orNone(applyEdit(br as BlockRevision, a, b, null), br as BlockRevision));
  if (next !== map.get(stashRevKey(key))) map.set(stashRevKey(key), next);
}
