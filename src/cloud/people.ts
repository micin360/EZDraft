/**
 * People a shared project is shared with by e-mail (D-183): the owner (or a Správce) adds a person with a
 * role; the rules give access to an account whose e-mail is VERIFIED and listed. No DOM and no Firebase
 * here – the logic is tested in Node (tests/people-test.ts).
 *
 * In the project's team document (Firestore, `teams/{pid}` – read only by the owner and the people who
 * accepted):
 *   people:   string[]                 the e-mails (lower case) of everybody invited
 *   roles:    { [email]: PersonRole }  the role of each of them (the same e-mails as `people`)
 *   joined:   string[]                 who accepted the invitation (D-191) – only they have access; the
 *                                      „Sdíleno se mnou“ query looks here
 *   declined: string[]                 who declined it (D-191)
 * Everybody else in `people` is invited and has not answered yet: their invitation is `invites/{pid}~{email}`.
 */
import { cleanShortText, stripInvisible } from '../shorttext';

export type PersonRole = 'admin' | 'editor' | 'viewer';

/** Where a person stands with the invitation (D-191). */
export type PersonStatus = 'pending' | 'joined' | 'declined';

export interface Person {
  email: string;
  role: PersonRole;
  /** Missing = 'pending' (not answered yet). */
  status?: PersonStatus;
}

export const STATUS_LABEL: Record<PersonStatus, string> = {
  pending: 'Čeká na přijetí',
  joined: '',
  declined: 'Odmítl(a) pozvánku',
};

/** The person's status ('pending' when not given). */
export const statusOf = (p: Person): PersonStatus => p.status ?? 'pending';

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

const strings = (v: unknown): Set<string> => new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** The people of a project's team (unknown or malformed entries left out), in the stored order, with their status. */
export function readPeople(d: { people?: unknown; roles?: unknown; joined?: unknown; declined?: unknown }): Person[] {
  const roles = d.roles && typeof d.roles === 'object' ? (d.roles as Record<string, unknown>) : {};
  const list = Array.isArray(d.people) ? d.people : [];
  const joined = strings(d.joined);
  const declined = strings(d.declined);
  const out: Person[] = [];
  const seen = new Set<string>();
  for (const e of list) {
    if (typeof e !== 'string' || seen.has(e)) continue;
    const role = roles[e];
    if (!isRole(role)) continue;
    seen.add(e);
    out.push({ email: e, role, status: joined.has(e) ? 'joined' : declined.has(e) ? 'declined' : 'pending' });
  }
  return out;
}

/** The fields written for a list of people (all four always together – the rules check they agree). */
export function peopleFields(list: readonly Person[]): { people: string[]; roles: Record<string, PersonRole>; joined: string[]; declined: string[] } {
  const roles: Record<string, PersonRole> = {};
  for (const p of list) roles[p.email] = p.role;
  return {
    people: list.map((p) => p.email),
    roles,
    joined: list.filter((p) => statusOf(p) === 'joined').map((p) => p.email),
    declined: list.filter((p) => statusOf(p) === 'declined').map((p) => p.email),
  };
}

/** The account's e-mail the rules accept: only a verified one (anyone could register an unverified one). */
export function verifiedEmail(user: { email?: string; verified?: boolean } | null | undefined): string {
  return user?.verified && user.email ? normEmail(user.email) : '';
}

/**
 * The account's role among the people of the document; null = not listed, invited but not accepted yet
 * (D-191), or e-mail not verified.
 */
export function memberRole(d: { people?: unknown; roles?: unknown; joined?: unknown; declined?: unknown }, user: { email?: string; verified?: boolean }): PersonRole | null {
  const email = verifiedEmail(user);
  if (!email) return null;
  const p = readPeople(d).find((q) => q.email === email);
  return p && statusOf(p) === 'joined' ? p.role : null;
}

/** The account may manage the people and the link: the owner or a Správce. */
export function canManage(d: { owner?: unknown; people?: unknown; roles?: unknown; joined?: unknown; declined?: unknown }, user: { uid: string; email?: string; verified?: boolean }): boolean {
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

/** The list with the person added (at the end, invited) or their role changed (their status kept). */
export function withPerson(list: readonly Person[], email: string, role: PersonRole): Person[] {
  const e = normEmail(email);
  if (list.some((p) => p.email === e)) return list.map((p) => (p.email === e ? { ...p, role } : p));
  return [...list, { email: e, role, status: 'pending' }];
}

/** The list with the role of a person who is in it changed (their status kept); someone removed meanwhile stays removed. */
export function withRole(list: readonly Person[], email: string, role: PersonRole): Person[] {
  const e = normEmail(email);
  return list.map((p) => (p.email === e ? { ...p, role } : p));
}

/** „Pozvat znovu“ (D-191): a person who declined is invited again; anybody else as they are. */
export function reinvited(list: readonly Person[], email: string): Person[] {
  const e = normEmail(email);
  return list.map((p) => (p.email === e && statusOf(p) === 'declined' ? { ...p, status: 'pending' } : p));
}

/** The list without the person. */
export function withoutPerson(list: readonly Person[], email: string): Person[] {
  const e = normEmail(email);
  return list.filter((p) => p.email !== e);
}

/**
 * A removed person put back at the place they had (Vrátit) – with their role, invited again (only the person
 * accepts, D-191), unless added again meanwhile or the list got full meanwhile (then the list as it is).
 */
export function restorePerson(list: readonly Person[], removed: Person, at: number): Person[] {
  if (list.some((p) => p.email === removed.email) || list.length >= MAX_PEOPLE) return [...list];
  const out = [...list];
  out.splice(Math.max(0, Math.min(at, out.length)), 0, { email: removed.email, role: removed.role, status: 'pending' });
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
    out.push({ email: p.email, role: p.role, status: 'pending' }); // invited – only they accept (D-191)
    added++;
  }
  return { list: out, added, over };
}

/** The e-mails among `next` whose invitation must exist now: invited, and not waiting already in `now` (D-191). */
export function newlyInvited(now: readonly Person[], next: readonly Person[]): string[] {
  const before = new Map(now.map((p) => [p.email, statusOf(p)]));
  return next.filter((p) => statusOf(p) === 'pending' && before.get(p.email) !== 'pending').map((p) => p.email);
}

/** The e-mails whose waiting invitation goes: invited in `now`, removed or no longer waiting in `next` (D-191). */
export function invitesGone(now: readonly Person[], next: readonly Person[]): string[] {
  const after = new Map(next.map((p) => [p.email, statusOf(p)]));
  return now.filter((p) => statusOf(p) === 'pending' && after.get(p.email) !== 'pending').map((p) => p.email);
}

/** An invitation's document id: `{pid}~{e-mail}` (the rules check it). */
export const inviteId = (pid: string, email: string): string => `${pid}~${normEmail(email)}`;

/** The longest title an invitation carries (the rules check it). */
export const INVITE_TITLE_MAX = 200;

/** A project's title as an invitation carries it: plain text without invisible characters, at most 200 characters. */
export function inviteTitle(title: unknown): string {
  // One line (no line breaks to push text around in a question or an e-mail), without invisible characters.
  const t = cleanShortText(String(title ?? ''), INVITE_TITLE_MAX) || 'Bez názvu';
  // At most 200 UTF-16 units (never more characters, however the rules count), never half a character.
  let out = '';
  for (const ch of t) {
    if (out.length + ch.length > INVITE_TITLE_MAX) break;
    out += ch;
  }
  return out;
}

/**
 * „Napsat e-mail“ (D-191): the e-mail the inviter sends themselves – the subject and the text, nothing of the
 * project but its title and no link (the colleague finds the invitation in EZDraft).
 */
export function inviteMail(to: string, title: string): { to: string; subject: string; body: string } {
  return {
    to: normEmail(to),
    subject: 'Pozvánka do projektu v EZDraftu',
    body:
      `Dobrý den,\n\npozval(a) jsem vás do projektu „${inviteTitle(title)}“ v EZDraftu.\n\n` +
      `Přihlaste se v EZDraftu účtem s adresou ${normEmail(to)} (přes Google, nebo e-mailem a heslem). ` +
      'Pozvánku najdete v Projektech v části „Pozvánky“ – tam ji přijmete, nebo odmítnete.\n',
  };
}
