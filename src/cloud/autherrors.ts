/**
 * Czech texts for Firebase Auth errors (D-183) – by the error code only, never the server's English
 * message; never telling whether an e-mail has an account. No Firebase here (tested in Node).
 */
import { partErrText } from '../lazypart';

export const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : '';
};

/** Another account signed in while this sign-in was going on (in another window): that one stays (D-232). */
export class OtherAccountError extends Error {
  readonly code = 'app/other-account';
  constructor(readonly account: { uid: string; email: string }) {
    super(`Mezitím se přihlásil účet ${account.email} a zůstal přihlášený. Chcete-li použít jiný účet, nejdřív se odhlaste a pak se přihlaste znovu.`);
    this.name = 'OtherAccountError';
  }
}

/** A Czech text for a Firebase Auth error (the code only – never the server's English message). */
export function authErrorText(e: unknown): string {
  switch (codeOf(e)) {
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Nesprávný e-mail nebo heslo.';
    case 'auth/invalid-email':
    case 'auth/missing-email':
      return 'Tohle nevypadá jako e-mailová adresa.';
    case 'app/unverified':
      return 'E-mail ještě není ověřený. Otevřete odkaz, který jsme vám poslali (i ve složce se spamem), nebo si ho nechte poslat znovu.';
    case 'app/other-account':
      return 'Přihlášení se zastavilo, aby účet přihlášený mezitím nenahradilo bez vašeho souhlasu.';
    case 'auth/email-already-in-use':
      // Creating an account tells this even with the enumeration protection on (a limit of signing up itself);
      // signing in and resetting a password tell nothing (G4 #347).
      return 'S tímto e-mailem už účet existuje – přihlaste se, nebo si nechte poslat odkaz na nové heslo.';
    case 'auth/weak-password':
    case 'auth/missing-password':
    case 'auth/password-does-not-meet-requirements':
      return 'Heslo je příliš krátké nebo slabé – zvolte delší.';
    case 'auth/too-many-requests':
      return 'Příliš mnoho pokusů. Počkejte chvíli a zkuste to znovu.';
    case 'auth/quota-exceeded':
      return 'Denní limit e-mailů je vyčerpaný. Zkuste to zítra.';
    case 'auth/network-request-failed':
      return 'Bez připojení k internetu se přihlásit nejde. Zkuste to, až budete online.';
    case 'auth/operation-not-allowed':
      return 'Přihlášení e-mailem a heslem není v projektu Firebase zapnuté (Firebase konzole → Authentication → Sign-in method → Email/Password).';
    case 'auth/user-disabled':
      return 'Tento účet je zablokovaný.';
    case 'auth/requires-recent-login':
      return 'Z bezpečnostních důvodů se nejdřív odhlaste a znovu přihlaste.';
    case 'auth/account-exists-with-different-credential':
      return 'K tomuto e-mailu už patří účet s jiným způsobem přihlášení – přihlaste se tak, jak jste účet založili.';
    default:
      return partErrText(e) ?? (e instanceof Error && !codeOf(e) ? e.message : 'Akce se nezdařila. Zkuste to prosím znovu.');
  }
}
