/**
 * Unlocking the numbers given out to the crew (scenes, #345 pages) – after asking. Kept out of main.ts so that it can
 * be tested.
 */
import { ask } from './fileio';
import type { Project } from './types';

export interface UnlockHost {
  project(): Project;
  readOnly(): boolean;
  say(text: string): void;
  /** Read-only since the question was asked: said (or the bar of the other window flashed). */
  refusedLate(): void;
}

/** True = unlocked. (No step of Zpět: the locked numbers are gone.) */
export async function unlockScenes(h: UnlockHost): Promise<boolean> {
  if (!(await ask('Odemknout čísla scén?\n\nScény se znovu očíslují 1, 2, 3 … a čísla v rozpisech štábu přestanou odpovídat.'))) return false;
  if (h.readOnly()) return h.refusedLate(), false; // meanwhile (#575)
  h.project().sceneLock = { locked: false, numbers: {} };
  return true;
}

/** `step` = runs it as one step of Zpět / Znovu. */
export async function unlockPages(h: UnlockHost, step: (f: () => void) => unknown): Promise<void> {
  if (!(await ask('Odemknout strany?\n\nStrany se znovu očíslují 1, 2, 3 … a čísla v rozdaných stránkách přestanou odpovídat.'))) return;
  if (h.readOnly()) return h.refusedLate(); // meanwhile
  step(() => delete h.project().pageLock);
}
