/**
 * A colleague's project as it is shown here, kept as a copy of its account on this device before its shared version takes
 * its place (D-204, D-256): what it holds may never have been sent, and sent again it could double.
 */
import type { Project } from '../types';
import { addProjectCopy, hasProjectCopy } from './devicecopies';

/** True = it is on the Projects page (the same content only once); false = no room for it. */
export async function keepGuestCopy(owner: string, pid: string, title: string, p: Project): Promise<boolean> {
  const { share: _share, ...rest } = p;
  const content = JSON.stringify(rest);
  return (await hasProjectCopy(owner, pid, content)) || (await addProjectCopy({ uid: owner, pid, title, content, guest: true })) !== null;
}
