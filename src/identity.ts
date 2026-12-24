/** The writer's name, used to sign ScriptNotes and comments so a team can tell who said what. */
import { FIRST_KEY, isFirst, readOwn, signedIn, writeOwn } from './accountkeys';
import { getSetting, setSetting } from './settings';
import { stripInvisible } from './shorttext';

/**
 * Whose name it is (#606, D-213): signed out the device's (`aidraft.author`, a trimmed string, D-067); every account
 * has its own (`aidraft.author:<uid>`). The first account and the device share one name until another account comes
 * (`noteAccount`); another account starts with the name of its account, else none – never somebody else's.
 */
const ownKey = (uid: string) => `aidraft.author:${uid}`;

export function getAuthor(): string {
  const a = signedIn();
  const own = a ? readOwn(ownKey(a.uid)) : null;
  // A name stored before D-120 may still hold invisible characters.
  if (a && own !== null) return stripInvisible(own);
  if (a && !isFirst(a.uid)) return nameTag(a.name) ?? '';
  return stripInvisible(getSetting('author'));
}

/** Whose name `getAuthor` gives: the account's uid, '' = the device's (compared only – to know it changed). */
export const authorSlot = (): string => signedIn()?.uid ?? '';

/**
 * An account was signed in: when it is not the first one here, the first one's name is its own from now on (the
 * device's may be changed by anyone signed out).
 */
export function noteAccount() {
  const a = signedIn();
  const first = readOwn(FIRST_KEY);
  if (!a || !first || a.uid === first || readOwn(ownKey(first)) !== null) return;
  writeOwn(ownKey(first), getSetting('author'));
}

/** A name as it goes on records (conflicts, K5): no invisible characters (D-120), trimmed, at most 100 characters; none -> undefined. */
export function nameTag(name: string): string | undefined {
  const t = Array.from(stripInvisible(name).trim()).slice(0, 100).join('').trim();
  return t || undefined;
}

/** The author's name for records (self-stated, not an audit trail). */
export function authorTag(): string | undefined {
  return nameTag(getAuthor());
}

/** false = not stored on this device (applies until the app closes). */
export function setAuthor(name: string): boolean {
  const n = stripInvisible(name).trim();
  const a = signedIn();
  if (a && (!isFirst(a.uid) || readOwn(ownKey(a.uid)) !== null)) return writeOwn(ownKey(a.uid), n);
  return setSetting('author', n);
}

/** The name given when none was known – not over one known meanwhile (another account signed in while asked). */
export const giveAuthor = (name: string): boolean => !!getAuthor() || setAuthor(name);

export const nowIso = () => new Date().toISOString();

export function formatDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('cs-CZ');
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
