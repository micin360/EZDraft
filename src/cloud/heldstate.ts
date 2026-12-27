/**
 * How far into the shared document some content goes (#742, D-264): the state vector of what was shown when the content
 * was taken to be saved (the project's file, the window's backup). Opened again, it is certain – never guessed from the
 * text – whether the shared copy on the device has all of it (it is shown) or misses the last words typed here (they
 * are filled in). Kept beside the content, never in the project; a file from elsewhere has none.
 */
import * as Y from 'yjs';
import { copyKey, db, getDoc, itemOwner } from '../local/db';

/** `<project id>|<state vector, base64>` */
export type Held = string;

/** What the open project's content holds now (set by the cloud controller); null = not known. */
export const heldNow: { of: (() => Held | null) | null } = { of: null };

const loaded = new WeakMap<object, Held>();
/** The project was read from content kept with `held` (a backup of this device). */
export function noteHeld(p: object, held: unknown) {
  if (typeof held === 'string' && held) loaded.set(p, held);
}
export const heldOf = (p: object): Held | null => loaded.get(p) ?? null;

export function toHeld(pid: string, sv: Map<number, number>): Held {
  return `${pid}|${btoa(String.fromCharCode(...Y.encodeStateVector(sv)))}`;
}

/** The state vector of `held` when it is of this shared project; null = another one's, unreadable. */
export function readHeld(held: Held | null | undefined, pid: string): Map<number, number> | null {
  if (!held?.startsWith(`${pid}|`)) return null;
  try {
    return Y.decodeStateVector(Uint8Array.from(atob(held.slice(pid.length + 1)), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** The clients whose edits `a` has and `b` doesn't. */
export const beyond = (a: ReadonlyMap<number, number>, b: ReadonlyMap<number, number>): number[] => [...a].filter(([c, n]) => n > (b.get(c) ?? 0)).map(([c]) => c);

/** The account's shared copy on this device with its queue has everything `held` says (nothing needs to be kept aside). */
export async function deviceHas(uid: string, pid: string, held: Held | null | undefined): Promise<boolean> {
  const want = readHeld(held, pid);
  if (!want) return false;
  try {
    const items = (await db.sync_queue.where('key').equals(pid).toArray()).filter((i) => i.kind === 'yjs' && itemOwner(i) === uid).sort((a, b) => a.seq! - b.seq!);
    const row = await getDoc(copyKey(uid, pid));
    if (!row?.state) return false;
    const has = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(row.state));
    for (const it of items) {
      try {
        const { from, to } = Y.parseUpdateMeta(it.payload as Uint8Array);
        for (const [c, n] of to) if ((from.get(c) ?? 0) <= (has.get(c) ?? 0)) has.set(c, Math.max(n, has.get(c) ?? 0));
      } catch {
        /* unreadable: not counted */
      }
    }
    return !beyond(want, has).length;
  } catch {
    return false;
  }
}
