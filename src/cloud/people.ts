/**
 * People a shared project is shared with by e-mail (D-183): the owner (or a Správce) adds a person with a
 * role; the rules give access to an account whose e-mail is VERIFIED and listed. No DOM and no Firebase
 * here – the logic is tested in Node (tests/people-test.ts).
 *
 * In the project's team document (Firestore, `teams/{pid}` – read only by the owner and the people in it):
 *   people: string[]                 the e-mails (lower case) – for the „Sdíleno se mnou“ query
 *   roles:  { [email]: PersonRole }  the role of each of them (the same e-mails as `people`)
 */
import { stripInvisible } from '../shorttext';

export type PersonRole = 'admin' | 'editor' | 'viewer';

export interface Person {
  email: string;
  role: PersonRole;
}

/** At most this many people per project (the rules check it too). */
export const MAX_PEOPLE = 50;

export const PERSON_ROLES: readonly PersonRole[] = ['admin', 'editor', 'viewer'];

export const ROLE_LABEL: Record<PersonRole, string> = { admin: 'Správce', editor: 'Editor', viewer: 'Čtenář' };

export const ROLE_HINT: Record<PersonRole, string> = {
  admin: 'Upravuje projekt a spravuje lidi a odkaz',
  editor: 'Upravuje projekt',
  viewer: 'Jen čte (a vidí ostatní)',
};

/** An e-mail as it is compared and stored: without invisible characters and spaces, lower case. */
export function normEmail(s: string): string {
  return stripInvisible(String(s ?? ''))
    .trim()
    .toLowerCase();
}

/** A plausible e-mail address (one @, a dot in the domain, no spaces). The server checks nothing more. */
export function isEmail(s: string): boolean {
  return s.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(s);
}

const isRole = (r: unknown): r is PersonRole => r === 'admin' || r === 'editor' || r === 'viewer';

/** The people of a project document (unknown or malformed entries left out), in the stored order. */
export function readPeople(d: { people?: unknown; roles?: unknown }): Person[] {
  const roles = d.roles && typeof d.roles === 'object' ? (d.roles as Record<string, unknown>) : {};
  const list = Array.isArray(d.people) ? d.people : [];
  const out: Person[] = [];
  const seen = new Set<string>();
  for (const e of list) {
    if (typeof e !== 'string' || seen.has(e)) continue;
    const role = roles[e];
    if (!isRole(role)) continue;
    seen.add(e);
    out.push({ email: e, role });
  }
  return out;
}

/** The fields written for a list of people (`people` and `roles` always together). */
export function peopleFields(list: readonly Person[]): { people: string[]; roles: Record<string, PersonRole> } {
  const roles: Record<string, PersonRole> = {};
  for (const p of list) roles[p.email] = p.role;
  return { people: list.map((p) => p.email), roles };
}

/** The account's e-mail the rules accept: only a verified one (anyone could register an unverified one). */
export function verifiedEmail(user: { email?: string; verified?: boolean } | null | undefined): string {
  return user?.verified && user.email ? normEmail(user.email) : '';
}

/** The account's role among the people of the document; null = not listed (or e-mail not verified). */
export function memberRole(d: { people?: unknown; roles?: unknown }, user: { email?: string; verified?: boolean }): PersonRole | null {
  const email = verifiedEmail(user);
  if (!email) return null;
  return readPeople(d).find((p) => p.email === email)?.role ?? null;
}

/** The account may manage the people and the link: the owner or a Správce. */
export function canManage(d: { owner?: unknown; people?: unknown; roles?: unknown }, user: { uid: string; email?: string; verified?: boolean }): boolean {
  return d.owner === user.uid || memberRole(d, user) === 'admin';
}

/** Why the e-mail can't be added (Czech, shown under the field); null = it can. */
export function addError(list: readonly Person[], email: string, ownEmails: readonly string[]): string | null {
  if (!email) return 'Napište e-mail.';
  if (!isEmail(email)) return 'Tohle nevypadá jako e-mailová adresa.';
  if (ownEmails.map(normEmail).includes(email)) return 'Svůj vlastní e-mail přidávat nemusíte – projekt už máte.';
  if (list.some((p) => p.email === email)) return 'Tento člověk už v seznamu je – roli změníte v seznamu.';
  if (list.length >= MAX_PEOPLE) return `Projekt jde sdílet nejvýš s ${MAX_PEOPLE} lidmi.`;
  return null;
}

/** The list with the person added (at the end) or their role changed. */
export function withPerson(list: readonly Person[], email: string, role: PersonRole): Person[] {
  const e = normEmail(email);
  if (list.some((p) => p.email === e)) return list.map((p) => (p.email === e ? { email: e, role } : p));
  return [...list, { email: e, role }];
}

/** The list with the role of a person who is in it changed; someone removed meanwhile stays removed. */
export function withRole(list: readonly Person[], email: string, role: PersonRole): Person[] {
  const e = normEmail(email);
  return list.map((p) => (p.email === e ? { email: e, role } : p));
}

/** The list without the person. */
export function withoutPerson(list: readonly Person[], email: string): Person[] {
  const e = normEmail(email);
  return list.filter((p) => p.email !== e);
}

/**
 * A removed person put back at the place they had (Vrátit) – with their role, unless added again meanwhile
 * or the list got full meanwhile (then the list as it is).
 */
export function restorePerson(list: readonly Person[], removed: Person, at: number): Person[] {
  if (list.some((p) => p.email === removed.email) || list.length >= MAX_PEOPLE) return [...list];
  const out = [...list];
  out.splice(Math.max(0, Math.min(at, out.length)), 0, removed);
  return out;
}

/**
 * „Přidat lidi z jiného projektu“: the people of `from` not yet in `list` added with their roles (never the
 * owner's own e-mails, never over the limit). `added` = how many came.
 */
export function mergePeople(list: readonly Person[], from: readonly Person[], ownEmails: readonly string[]): { list: Person[]; added: number; over: number } {
  const own = new Set(ownEmails.map(normEmail));
  const out = [...list];
  let added = 0;
  let over = 0;
  for (const p of from) {
    if (own.has(p.email) || out.some((q) => q.email === p.email)) continue;
    if (out.length >= MAX_PEOPLE) {
      over++;
      continue;
    }
    out.push({ ...p });
    added++;
  }
  return { list: out, added, over };
}
