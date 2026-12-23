/**
 * Deleting after a question (#575). The question of the desktop app doesn't stop the app: a collaborator's
 * change may arrive while it is open. What is to go is therefore read again after the answer (always by id) –
 * gone meanwhile = nothing is deleted, changed meanwhile = asked once more (saying so), changed again = left
 * alone. The caller deletes only on 'yes', by the id, in the project as it is then.
 */
import { stableStringify } from './cloud/engine';
import { ask } from './fileio';

/**
 * 'yes' = delete it now; 'no' = declined; 'readonly' = the project became read-only; 'gone' = nothing to delete
 * any more (or another project is open); 'changed' = it keeps changing (nothing deleted).
 */
export type DeleteAnswer = 'yes' | 'no' | 'readonly' | 'gone' | 'changed';

export const CHANGED_WHILE_ASKING = 'Kolega to mezitím upravil – zkontrolujte, jestli chcete opravdu pokračovat.';
export const STILL_CHANGING = 'Kolega to právě upravuje – nic se nezměnilo. Zkuste to za chvíli znovu.';

export const NOW_READONLY = 'Projekt je teď jen pro čtení – nic se nezměnilo.';
export const GONE_MEANWHILE = 'Položka už v otevřeném projektu není – nic se nezměnilo.';
export const OTHER_PROJECT = 'Mezitím se otevřel jiný projekt – nic se nezměnilo.';

/** True = go on; else says why nothing was done (D-201; declined = nothing to say). */
export function goesOn(answer: DeleteAnswer, say: (text: string) => unknown, gone = GONE_MEANWHILE): boolean {
  if (answer === 'readonly') say(NOW_READONLY);
  if (answer === 'gone') say(gone);
  if (answer === 'changed') say(STILL_CHANGING);
  return answer === 'yes';
}

export interface DeleteQuestion {
  /**
   * What would be lost, as the project has it now; null = it isn't there. Not what may change without a loss (a
   * position). Several things = a Map by their ids (empty = none left): asked again only when one is new or
   * changed – never when a collaborator took one away.
   */
  now(): unknown;
  /** The question, written for the state it is asked in. */
  text(): string;
  labels?(): { ok: string; cancel: string };
  readOnly?(): boolean;
}

export async function askDelete(q: DeleteQuestion): Promise<DeleteAnswer> {
  const read = (): Map<unknown, string> | null => {
    const v = q.now();
    if (v === null || v === undefined) return null;
    const m = v instanceof Map ? v : new Map<unknown, unknown>([['', v]]);
    return m.size ? new Map([...m].map(([k, x]) => [k, stableStringify(x)])) : null;
  };
  let was = read();
  if (was === null) return 'gone';
  for (const again of [false, true]) {
    if (!(await ask(again ? `${CHANGED_WHILE_ASKING}\n\n${q.text()}` : q.text(), q.labels?.()).catch(() => false))) return 'no';
    if (q.readOnly?.()) return 'readonly';
    const cur = read();
    if (cur === null) return 'gone';
    const seen = was;
    if ([...cur].every(([k, x]) => seen.get(k) === x)) return 'yes';
    was = cur;
  }
  return 'changed';
}
