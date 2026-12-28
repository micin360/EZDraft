/**
 * A rename the app ended in the middle of (#822, D-269): the project's folder has its new name, its file not yet. It is
 * finished once the project is open, the same way as a rename by the user – only the app's own one, only to a free name.
 */
import { locKeyOf, type ProjectStore } from './store';

export interface CutRenameHost {
  store: Pick<ProjectStore, 'placed' | 'leftBehind' | 'unfinishedRename' | 'locKey'>;
  /** Is it still the project it began with? */
  still(): boolean;
  readOnly(): boolean;
  /** What the device keeps by a project's place goes with it; `to` null = only what a new project there must not have. */
  movePlace(from: string, to: string | null): void;
  /** Renames the open project; false = not done (nothing is said). */
  rename(name: string): Promise<boolean>;
}

/** True = finished just now. When it can't be, the project stays as it is, nothing is asked or said. */
export async function finishCutRename(h: CutRenameHost): Promise<boolean> {
  await h.store.placed(); // what is kept by the old place may be on its way here
  await h.store.leftBehind().catch(() => undefined); // renamed whole, only that didn't go along
  const cut = await h.store.unfinishedRename().catch(() => null);
  const here = h.store.locKey;
  if (!cut || !here || !h.still() || h.readOnly()) return false;
  const from = locKeyOf(cut.from)!;
  if (cut.own) h.movePlace(from, here);
  else if (!cut.given) h.movePlace(from, null);
  return cut.free && (await h.rename(cut.name));
}
