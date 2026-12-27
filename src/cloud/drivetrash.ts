/**
 * Whether a project's file on Google Drive is in the trash (#731, D-260). Drive goes on taking saves into a file in the
 * trash and deletes it after 30 days, so the user has to be told. Nothing is asked for that: drive.ts notes what the
 * answers it gets anyway say (the state read before a save, the answer of the upload, opening, renaming).
 *
 * Kept per account and file, in memory. The other windows of the device are told of a change (`onTrashNews`,
 * `takeTrashNews`): one that only shows the project never asks Drive. No DOM.
 */
import { currentAccount } from '../local/db';

/** What an answer of Drive says about it; `explicitlyTrashed` false = only a folder above the file was put there. */
export interface TrashFields {
  trashed?: boolean;
  explicitlyTrashed?: boolean;
  ownedByMe?: boolean;
  name?: string;
}
/** The fields to ask for. */
export const TRASH_FIELDS = 'trashed,explicitlyTrashed,ownedByMe';

/** `trash`: in the trash (`own` = the account may take it out, `folder` = with its folder); `gone`: not found after that. */
export type TrashState = { kind: 'trash'; own: boolean; folder: boolean } | { kind: 'gone' };

const states = new Map<string, TrashState>();
/** The latest request each file's state is from: an answer to an earlier one says nothing any more. */
const from = new Map<string, number>();
/** Files whose user was told that a save went to the trash while the project was not open. */
const told = new Set<string>();
const keyOf = (uid: string, id: string) => JSON.stringify([uid, id]);

let turn = 0;
/** Taken before a request is sent; given back with its answer. */
export const trashTurn = (): number => ++turn;

const listeners = new Set<() => void>();
export function onTrashChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
let post: ((what: string) => void) | null = null;
/** How the other windows are told of a change. */
export function onTrashNews(fn: (what: string) => void): void {
  post = fn;
}
let sentThere: ((id: string, name: string, own: boolean) => void) | null = null;
/** A save was uploaded into a file in the trash: said once for a file until it is out again. */
export function onSentToTrash(fn: (id: string, name: string, own: boolean) => void): void {
  sentThere = fn;
}

/** Telling others never fails the request whose answer is noted (an upload that went through stays one). */
function tell(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    console.error(e);
  }
}

/** The state of the signed-in account's file, null = not in the trash as far as is known. */
export function trashState(id: string | null | undefined): TrashState | null {
  const uid = currentAccount();
  return (uid && id && states.get(keyOf(uid, id))) || null;
}

function put(k: string, s: TrashState | null): boolean {
  if (JSON.stringify(states.get(k) ?? null) === JSON.stringify(s)) return false;
  if (s) states.set(k, s);
  else states.delete(k);
  if (s?.kind !== 'trash') told.delete(k);
  for (const fn of [...listeners]) tell(fn);
  return true;
}

/**
 * What Drive answered about the file (`null` = 404) to a request begun at `at` under `uid`; `sent` = it was an upload.
 * An answer without `trashed` says nothing.
 */
export function noteTrash(uid: string | null, id: string, f: TrashFields | null, at: number, sent = false): void {
  if (!uid || currentAccount() !== uid) return; // another account's token may have been answered
  const k = keyOf(uid, id);
  if (f && typeof f.trashed !== 'boolean') return;
  if ((from.get(k) ?? 0) <= at) {
    const first = !from.has(k);
    from.set(k, at);
    // Not found: only what follows after the trash is said here, any other missing file as before (the outbox).
    const s: TrashState | null = !f ? (states.has(k) ? { kind: 'gone' } : null) : f.trashed ? { kind: 'trash', own: f.ownedByMe === true, folder: f.explicitlyTrashed === false } : null;
    // The first thing known here is news too: another window may still show what was true before this one began.
    if (put(k, s) || first) tell(() => post?.(NEWS + JSON.stringify([uid, id, f ? s : { kind: 'gone' }])));
  }
  // A long upload is overtaken by later questions: that it went there holds, unless the file is known to be out since.
  if (sent && f?.trashed && states.get(k)?.kind === 'trash' && !told.has(k)) {
    told.add(k);
    tell(() => sentThere?.(id, f.name ?? '', f.ownedByMe === true));
  }
}

const NEWS = 'drive-trash:';
/** News of another window: true = it was about this. */
export function takeTrashNews(what: string): boolean {
  if (!what.startsWith(NEWS)) return false;
  try {
    const [uid, id, s] = JSON.parse(what.slice(NEWS.length)) as [unknown, unknown, Partial<Record<string, unknown>> | null];
    if (typeof uid !== 'string' || typeof id !== 'string') return true;
    const k = keyOf(uid, id);
    from.set(k, trashTurn());
    put(k, s?.kind === 'trash' ? { kind: 'trash', own: s.own === true, folder: s.folder === true } : s?.kind === 'gone' && states.has(k) ? { kind: 'gone' } : null);
  } catch {
    /* not ours */
  }
  return true;
}

/**
 * Why the project's folder stays in the trash while its file is taken out of it (#749): another account's; a
 * folder above it is in the trash too; not made by this app for a project; maybe more in it than this project; Drive refused; it
 * can't be seen by this app.
 */
export type FolderStays = 'theirs' | 'above' | 'plain' | 'more' | 'refused' | 'hidden';
/** How taking the file out of the trash ended; `alone-…`, `moved` = out, but Drive moved it to My Drive; `unsure` = Drive did not say. */
export type RestoreResult = 'ok' | 'moved' | `alone-${FolderStays}` | 'gone' | 'other' | 'above' | 'still' | 'unsure';
