/**
 * No connection (#645) and a damaged file (#659), in Czech: the browsers' (and the desktop app's HTTP plugin's) own texts are English and may
 * carry an address. The one place that knows them – every place that shows an error comes here (errText,
 * firestoreErrText, authErrorText). The error itself is never changed: isNetworkError and the retries read it.
 */
import { partErrText } from './lazypart';

// Chromium (newer ones add the host), Firefox, Safari (its texts by the cause), the desktop app; the connection lost
// while an answer was being read; Firebase's sign-in.
const NO_CONNECTION =
  /^(?:(?:Failed to fetch|Load failed)(?: \([^)]*\))?\.?|NetworkError when attempting to fetch resource\.?|The (?:network connection was lost|Internet connection appears to be offline|request timed out)\.?|A server with the specified hostname could not be found\.?|Could not connect to the server\.?|error sending request\b.*|network error|Error in (?:input|body) stream|Firebase: .*\(auth\/network-request-failed\)\.?)$/is;
// The desktop app, the connection lost while an answer was read: also said of an answer that is no JSON (the updates'),
// so it is one only for Drive, whose answers are read as bytes.
const LOST_BODY = /^error decoding response body\b/i;
const DRIVE_ADDRESS = /googleapis\.com\/(?:upload\/)?drive\//i;

const ofDrive = new WeakSet<object>();
/**
 * Marks an error of a request to Google Drive (the same error back): its text names Drive. The desktop app's HTTP
 * plugin throws a bare text when the connection is lost: an error with the very same text.
 */
export function fromDrive(e: unknown): unknown {
  const err = typeof e === 'string' && (NO_CONNECTION.test(e) || LOST_BODY.test(e)) ? new Error(e) : e;
  if (typeof err === 'object' && err !== null) ofDrive.add(err);
  return err;
}

/** Drive's answer (not a project's content) that is no JSON: a sign-in page of a public Wi-Fi, a proxy. */
const DRIVE_UNREADABLE = 'Google Disk poslal odpověď, které aplikace nerozumí. Zkontrolujte připojení k internetu a zkuste to znovu.';

/** The Czech text of a failed connection; null = another error (shown as it is). */
export function netErrText(e: unknown): string | null {
  const m = typeof e === 'string' ? e : e instanceof Error ? e.message : '';
  const marked = typeof e === 'object' && e !== null && ofDrive.has(e);
  if (marked && (e as { name?: unknown }).name === 'SyntaxError') {
    console.warn('unreadable answer of Drive:', e);
    return DRIVE_UNREADABLE;
  }
  if (!NO_CONNECTION.test(m) && !(marked && LOST_BODY.test(m))) return null;
  const drive = marked || DRIVE_ADDRESS.test(m);
  return `Nepodařilo se spojit ${drive ? 's Google Diskem' : 'se serverem'}. Zkontrolujte připojení k internetu a zkuste to znovu.`;
}

export const DAMAGED_FILE = 'Soubor je poškozený nebo neúplný, a tak ho nejde otevřít. Zkuste jeho starší verzi, zálohu z úvodní stránky nebo kopii na Google Disku.';
/** The same of a version and of a copy kept on the device (or a version on Drive). */
export const DAMAGED_VERSION = 'Verze je poškozená nebo neúplná, a tak ji nejde přečíst. Zkuste jinou verzi nebo zálohu, tuhle si můžete stáhnout jako soubor.';
export const DAMAGED_COPY = 'Kopie je poškozená nebo neúplná, a tak ji nejde otevřít. Zkuste jinou kopii, verzi nebo zálohu, tuhle si můžete stáhnout jako soubor.';
/** The Czech text (`text`) of a file whose JSON can't be read (cut short, damaged); null = another error. The browser's own goes to the console. */
export function damagedFileText(e: unknown, text = DAMAGED_FILE): string | null {
  // Every engine names JSON (a SyntaxError of a regular expression doesn't).
  if (!(e instanceof SyntaxError) || !/JSON/.test(e.message) || ofDrive.has(e)) return null;
  console.warn('damaged JSON:', e);
  return text;
}

/** A reason put in brackets inside a sentence: without its own full stop. */
export const inBrackets = (reason: string): string => reason.replace(/\.$/, '');

/** The Czech text of a failure of the web itself – a part of the app not downloaded, no connection; null = another one. */
export const webErrText = (e: unknown): string | null => partErrText(e) ?? netErrText(e);
