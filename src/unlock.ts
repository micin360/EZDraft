/**
 * Unlocking the numbers given out to the crew (scenes, #345 pages) – after asking. Kept out of main.ts so that it can
 * be tested.
 */
import { holdsHere, NOW_READONLY } from './askdelete';
import { ask } from './fileio';
import type { Project } from './types';

export interface UnlockHost {
  project(): Project;
  readOnly(): boolean;
  say(text: string): void;
  /** Read-only since the question was asked: said (or the bar of the other window flashed). */
  refusedLate(): void;
}

/** Taken before the question: whether its answer still holds (#775). */
const holds = (h: UnlockHost) => holdsHere((t) => (t === NOW_READONLY ? h.refusedLate() : h.say(t)), () => h.readOnly());

/** True = unlocked. (No step of Zpět: the locked numbers are gone.) */
export async function unlockScenes(h: UnlockHost): Promise<boolean> {
  const here = holds(h);
  if (!(await ask('Odemknout čísla scén?\n\nScény se znovu očíslují 1, 2, 3 … a čísla v rozpisech štábu přestanou odpovídat.'))) return false;
  if (!here()) return false;
  h.project().sceneLock = { locked: false, numbers: {} };
  return true;
}

/** `step` = runs it as one step of Zpět / Znovu. */
export async function unlockPages(h: UnlockHost, step: (f: () => void) => unknown): Promise<void> {
  const here = holds(h);
  if (!(await ask('Odemknout strany?\n\nStrany se znovu očíslují 1, 2, 3 … a čísla v rozdaných stránkách přestanou odpovídat.'))) return;
  if (!here()) return;
  step(() => delete h.project().pageLock);
}
