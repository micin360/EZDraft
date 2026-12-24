/**
 * Firestore's errors in Czech (#588): the SDK's own texts are English („Missing or insufficient permissions.“)
 * and never belong on the screen (the status bar, its tooltip, messages of the sharing).
 */
import { webErrText } from '../neterror';

// The SDK reports a refusal (the daily limit) of a read as „unavailable“ too (#597).
const NOT_ANSWERING = 'Server sdílených projektů teď neodpovídá – zkontrolujte připojení k internetu. Je-li v pořádku, může být vyčerpaný denní limit cloudu – zkuste to později.';
const REFUSED = 'Server sdílených projektů požadavek nepřijal – zkuste to prosím znovu.';

const TEXTS: Record<string, string> = {
  'permission-denied': 'Nemáte k tomu oprávnění – přístup ke sdílenému projektu se nejspíš mezitím změnil.',
  unauthenticated: 'Přihlášení už neplatí – přihlaste se prosím znovu.',
  unavailable: NOT_ANSWERING,
  'deadline-exceeded': NOT_ANSWERING,
  'resource-exhausted': 'Server teď požadavky nepřijímá (nejspíš je vyčerpaný denní limit cloudu) – zkuste to později.',
  'not-found': 'Sdílený projekt už neexistuje.',
  aborted: REFUSED,
  'already-exists': REFUSED,
  cancelled: REFUSED,
  'data-loss': REFUSED,
  'failed-precondition': REFUSED,
  internal: REFUSED,
  'invalid-argument': REFUSED,
  'out-of-range': REFUSED,
  unimplemented: REFUSED,
  unknown: REFUSED,
};

/** The Czech text of a Firestore error; null = not one (its own message is the app's). */
export function firestoreErrText(e: unknown): string | null {
  const web = webErrText(e); // Firebase itself could not be downloaded, no connection
  if (web) return web;
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string') return Object.prototype.hasOwnProperty.call(TEXTS, code) ? TEXTS[code] : null;
  // The app's own wait for the server's answer (firestore.ts; the English text also marks it as a network error).
  return unconfirmed(e) ? NOT_ANSWERING : null;
}

/** The server didn't confirm a write in time: it may have been written after all. */
export const unconfirmed = (e: unknown): boolean => e instanceof Error && e.message.startsWith('network timeout');

/**
 * The account changed while an action waited for the server (D-215): not known how it ended, so it is said like an
 * unconfirmed one (never „se nepodařilo“).
 */
export class AccountChangedError extends Error {
  constructor() {
    super('Účet se mezitím změnil. Zkontrolujte výsledek a případně to zkuste znovu.');
    this.name = 'UnconfirmedError';
  }
}

/** It ended because of the account (also found out before the app was told of the change; `reason` = StopSharingError's). */
export const accountChanged = (e: unknown): boolean => e instanceof AccountChangedError || (e as { reason?: unknown } | null)?.reason instanceof AccountChangedError;

/** A listener of the open project was refused: said until it is found out why (a moment later, firestore.ts `settle`). */
export const ACCESS_LOST = 'K projektu teď nemáte přístup – zjišťuji proč…';
