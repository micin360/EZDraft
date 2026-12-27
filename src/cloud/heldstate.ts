/**
 * How far into the shared document some content goes (#742, D-264): the state vector of what was shown when the content
 * was taken to be saved (the project's file, the window's backup). Opened again, it is certain – never guessed from the
 * text – whether the shared copy on the device has all of it (it is shown) or misses the last words typed here (they
 * are filled in). Kept beside the content, never in the project; a file from elsewhere has none.
 */
import * as Y from 'yjs';
import { copyKey, db, getDoc, itemOwner } from '../local/db';
import { readTails } from './tails';

/** `<project id>|<state vector, base64>|<how much is deleted>`; `+` after it: typed on since, before the shared copy was open. */
export type Held = string;

/** Edits by client, and how much of them is deleted (a state vector alone says nothing about deletions). */
export interface Reach {
  sv: ReadonlyMap<number, number>;
  del: number;
}

/** What the open project's content holds now (set by the cloud controller); null = not known. */
export const heldNow: { of: (() => Held | null) | null } = { of: null };

const loaded = new WeakMap<object, Held>();
/** The project was read from content kept with `held` (a backup of this device). */
export function noteHeld(p: object, held: unknown) {
  if (typeof held === 'string' && held) loaded.set(p, held);
}
export const heldOf = (p: object): Held | null => loaded.get(p) ?? null;

export function toHeld(pid: string, { sv, del }: Reach): Held {
  return `${pid}|${btoa(String.fromCharCode(...Y.encodeStateVector(new Map(sv))))}|${del}`;
}

/** What `held` says when it is of this shared project; null = another one's, unreadable. */
export function readHeld(held: Held | null | undefined, pid: string): Reach | null {
  const m = held?.startsWith(`${pid}|`) ? /^([^|]*)\|(\d+)\+?$/.exec(held.slice(pid.length + 1)) : null;
  if (!m) return null;
  try {
    return { sv: Y.decodeStateVector(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))), del: Number(m[2]) };
  } catch {
    return null;
  }
}

/** The content has more, typed while the shared copy wasn't open (only the content has it). */
export const typedOnHeld = (held: Held | null | undefined): boolean => !!held?.endsWith('+');
export const asTypedOn = (held: Held): Held => (typedOnHeld(held) ? held : `${held}+`);

/** How much one set of deletions deletes. */
export function deletedIn(ds: ReturnType<typeof Y.snapshot>['ds']): number {
  let n = 0;
  ds.clients.forEach((items) => items.forEach((d) => (n += d.len)));
  return n;
}

export function reachOf(doc: Y.Doc): Reach {
  const { sv, ds } = Y.snapshot(doc);
  return { sv, del: deletedIn(ds) };
}

/** The clients whose edits `a` has and `b` doesn't. */
export const beyond = (a: ReadonlyMap<number, number>, b: ReadonlyMap<number, number>): number[] => [...a].filter(([c, n]) => n > (b.get(c) ?? 0)).map(([c]) => c);

/** The account's shared copy on this device with its queue has everything `held` says (nothing needs to be kept aside). */
export async function deviceHas(uid: string, pid: string, held: Held | null | undefined): Promise<boolean> {
  const want = typedOnHeld(held) ? null : readHeld(held, pid);
  if (!want) return false;
  const doc = new Y.Doc();
  try {
    const items = (await db.sync_queue.where('key').equals(pid).toArray()).filter((i) => i.kind === 'yjs' && itemOwner(i) === uid).sort((a, b) => a.seq! - b.seq!);
    const tails = await readTails(uid, pid);
    const row = await getDoc(copyKey(uid, pid));
    if (!row?.state && !tails.length) return false;
    doc.transact(() => {
      for (const u of [row?.state, ...tails.map((r) => r.state), ...items.map((i) => i.payload)]) {
        try {
          if (u instanceof Uint8Array) Y.applyUpdate(doc, u);
        } catch {
          /* unreadable: not counted */
        }
      }
    });
    const has = reachOf(doc);
    return !beyond(want.sv, has.sv).length && want.del <= has.del;
  } catch {
    return false;
  } finally {
    doc.destroy();
  }
}
