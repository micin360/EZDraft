/**
 * What the open project is known by, in one place (#591): every thing this device (or the account) keeps per
 * project takes its key from here. A colleague's shared project has no `share` of its own (#563) and no file –
 * only the open session knows its shared id (`cloud.guestPidShown`), so a key made of `p.share` and the location
 * alone comes out empty for a guest.
 *
 * `meta.pid` travels with copies (Uložit jako, a copied file – D-163), the shared id and the location do not:
 * what must never pass from one project to another (the consent to machine translation, the notifications of a
 * shared project) goes by the shared id first.
 */
import { projectPid, type Project } from './types';

export interface ProjectIds {
  /** The project's own id (`meta.pid`), null = none (yet). */
  pid: string | null;
  /** The shared project's id – the same for the owner and every guest, on every device; null = not shared. */
  share: string | null;
  /** Where its file is (`locKeyOf`), null = not saved / a colleague's project. */
  loc: string | null;
}

/** `guestPid` = the id of the colleague's shared project shown now (`cloud.guestPidShown`), else null. */
export function projectIds(p: Pick<Project, 'meta' | 'share'>, loc: string | null, guestPid: string | null): ProjectIds {
  return { pid: projectPid(p), share: guestPid || p.share?.pid || null, loc };
}

const shareKey = (x: ProjectIds): string | null => (x.share ? `share:${x.share}` : null);

/** Harmless memory of the device (visited research notes, the README read – D-176). */
export const memoKey = (x: ProjectIds): string | null => x.pid ?? x.loc ?? shareKey(x);

/** The voices of the table read (D-163): never the location (those are only the automatic ones, `locVoicesKey`). */
export const voicesKey = (x: ProjectIds): string | null => x.pid ?? shareKey(x);

/** The consent to machine translation (D-196): never by `meta.pid` – a copy, or a colleague's project with the same id, is asked anew. */
export const consentKey = (x: ProjectIds): string | null => shareKey(x) ?? x.loc;

/** Where the project is: its file, else (a colleague's) the shared project; null = not saved. */
export const placeKey = (x: ProjectIds): string | null => x.loc ?? shareKey(x);

/**
 * The keys of the notifications' state (D-182), the one used first: `s:` a shared project, `p:` its own id,
 * `d:` a Drive file, `l:` a file on this device. A shared project is always `s:` – an id it gets later changes
 * nothing. The others are where the state may be from before (before it was shared, before it had an id).
 */
export function notifyKeys(x: ProjectIds): string[] {
  const out: string[] = [];
  if (x.share) out.push(`s:${x.share}`);
  if (x.pid) out.push(`p:${x.pid}`);
  if (x.loc) out.push(x.loc.startsWith('drive:') ? `d:${x.loc.slice(6)}` : `l:${x.loc}`);
  return out;
}
