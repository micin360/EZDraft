/**
 * Whose the things a person keeps on this device are, when several accounts take turns on it (#606, D-213) –
 * the author's name (identity.ts), the writing progress, the sprints, the statuses seen (like the notifications'
 * marks, D-210). Never anything of a project.
 *
 * The account that was first on the device keeps what the device already has, under the keys as before – with a
 * single account nothing changes and nothing is moved. Every other account has its own (`<key>:<uid>`, `personKey`).
 * Signed out, the last account's apply.
 */
export interface Account {
  uid: string;
  /** The account's own name, '' = it has none. */
  name: string;
}

/** The account that was first here (what the device kept before is its). */
export const FIRST_KEY = 'aidraft.account.first';
/** The account signed in here last – written by the notifications' marks (`ACCOUNT_KEY` of cloud/notifysync.ts, D-210). */
const LAST_KEY = 'aidraft.notify.uid';

/** What the storage refused (full, unavailable): applies until the app closes. */
const unsaved = new Map<string, string>();
export function readOwn(key: string): string | null {
  if (unsaved.has(key)) return unsaved.get(key)!;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
/** false = not stored on the device (applies until the app closes). */
export function writeOwn(key: string, v: string): boolean {
  try {
    localStorage.setItem(key, v);
    unsaved.delete(key);
    return true;
  } catch {
    unsaved.set(key, v);
    return false;
  }
}

let source: () => Account | null = () => null;

/**
 * Where the signed-in account is known from (once, before any sign-in). A device used before this version: the
 * account signed in last is taken for the first one – not whoever signs in next.
 */
export function setAccountSource(fn: () => Account | null) {
  source = fn;
  const last = readOwn(LAST_KEY);
  if (last && !readOwn(FIRST_KEY)) writeOwn(FIRST_KEY, last);
}

/** The account signed in here last (its name is not known), null = none was. */
export const lastAccount = (): Account | null => {
  const uid = readOwn(LAST_KEY);
  return uid ? { uid, name: '' } : null;
};

/** The account signed in now, null = none. */
export function signedIn(): Account | null {
  const a = source();
  if (a && !readOwn(FIRST_KEY)) writeOwn(FIRST_KEY, a.uid);
  return a;
}

export const isFirst = (uid: string): boolean => readOwn(FIRST_KEY) === uid;

/** Whose keys apply: '' = the keys as before (the first account's, or no account was here yet), else the uid. */
export function personSlot(): string {
  const who = signedIn()?.uid ?? readOwn(LAST_KEY);
  return !who || !readOwn(FIRST_KEY) || isFirst(who) ? '' : who;
}

/** The key of `base` of a person (`personSlot`). */
export const keyOf = (base: string, who: string): string => (who ? `${base}:${who}` : base);
/** … of the person now. */
export const personKey = (base: string): string => keyOf(base, personSlot());

/**
 * The name an account brings: without one the app shows its e-mail or „Uživatel“ (`toUser`) – never a signature
 * in a project, the user is asked for a name as without an account.
 */
export function nameOfAccount(u: { name: string }): string {
  const n = u.name.trim();
  return n === 'Uživatel' || n.includes('@') ? '' : n;
}
