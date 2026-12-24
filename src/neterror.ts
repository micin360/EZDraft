/**
 * No connection, in Czech (#645): the browsers' (and the desktop app's HTTP plugin's) own texts are English and may
 * carry an address. The one place that knows them – every place that shows an error comes here (errText,
 * firestoreErrText, authErrorText). The error itself is never changed: isNetworkError and the retries read it.
 */
import { partErrText } from './lazypart';

// Chromium (newer ones add the host), Firefox, Safari (its texts by the cause), the desktop app; the connection lost
// while an answer was being read; Firebase's sign-in.
const NO_CONNECTION =
  /^(?:(?:Failed to fetch|Load failed)(?: \([^)]*\))?\.?|NetworkError when attempting to fetch resource\.?|The (?:network connection was lost|Internet connection appears to be offline|request timed out)\.?|A server with the specified hostname could not be found\.?|Could not connect to the server\.?|error sending request\b.*|network error|Error in (?:input|body) stream|error decoding response body\b.*|Firebase: .*\(auth\/network-request-failed\)\.?)$/is;
const DRIVE_ADDRESS = /googleapis\.com\/(?:upload\/)?drive\//i;

const ofDrive = new WeakSet<object>();
/** Marks an error of a request to Google Drive (the same error back): its text names Drive. */
export function fromDrive<T>(e: T): T {
  if (typeof e === 'object' && e !== null) ofDrive.add(e);
  return e;
}

/** The Czech text of a failed connection; null = another error (shown as it is). */
export function netErrText(e: unknown): string | null {
  const m = typeof e === 'string' ? e : e instanceof Error ? e.message : '';
  if (!NO_CONNECTION.test(m)) return null;
  const drive = DRIVE_ADDRESS.test(m) || (typeof e === 'object' && e !== null && ofDrive.has(e));
  return `Nepodařilo se spojit ${drive ? 's Google Diskem' : 'se serverem'}. Zkontrolujte připojení k internetu a zkuste to znovu.`;
}

/** The Czech text of a failure of the web itself – a part of the app not downloaded, no connection; null = another one. */
export const webErrText = (e: unknown): string | null => partErrText(e) ?? netErrText(e);
