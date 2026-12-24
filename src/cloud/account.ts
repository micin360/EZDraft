/**
 * E-mail + password accounts (D-183) – Firebase Auth on the free Spark plan: create, sign in, forgotten
 * password, verifying the e-mail, changing the password. The same in the browser and in the Tauri app (no
 * OAuth, no system browser). The e-mails Firebase sends (verification, reset) are in Czech.
 *
 * Messages never tell whether an e-mail has an account (one text for a wrong e-mail or password; a reset
 * is „sent“ either way; creating an account answers the same either way). An account works only once its
 * e-mail is verified (owner's decision 2026-12-22, changing the earlier „works at once“).
 */
import { firebase } from './firebase';
import { toUser, type CloudUser } from './auth';
import { normEmail } from './people';
import { stripInvisible } from '../shorttext';
import { codeOf } from './autherrors';

/** Firebase's e-mails (verification, reset) and texts in Czech. */
async function auth() {
  const fb = await firebase();
  fb.auth.languageCode = 'cs';
  return fb;
}

/**
 * „Vytvořit účet“ (owner's decision 2026-12-22): the answer is always the same, so the form never tells
 * whether the address has an account. A new account gets the verification link and is signed out at once –
 * it works only after the link (the rules let only verified accounts in). An address that already has an
 * account gets the link to a new password instead (its owner learns about the attempt; the form shows the
 * same page). Other errors (no connection, invalid address) are thrown as they are.
 */
export async function signUpEmail(email: string, password: string, name: string): Promise<void> {
  const fb = await auth();
  const address = normEmail(email);
  let cred: import('firebase/auth').UserCredential;
  try {
    cred = await fb.A.createUserWithEmailAndPassword(fb.auth, address, password);
  } catch (e) {
    if (codeOf(e) !== 'auth/email-already-in-use') throw e;
    await fb.A.sendPasswordResetEmail(fb.auth, address).catch(() => undefined);
    return;
  }
  try {
    const display = stripInvisible(name).trim();
    if (display) await fb.A.updateProfile(cred.user, { displayName: display }).catch(() => undefined);
    // Not sent (e.g. the daily limit): signing in later offers to send it again.
    await fb.A.sendEmailVerification(cred.user).catch(() => undefined);
  } finally {
    await fb.A.signOut(fb.auth).catch(() => undefined);
  }
}

/** The account (e-mail not verified yet: signed out again, `app/unverified` – it may not be used yet). */
export async function signInEmail(email: string, password: string): Promise<CloudUser> {
  const fb = await auth();
  const cred = await fb.A.signInWithEmailAndPassword(fb.auth, normEmail(email), password);
  if (!cred.user.emailVerified) {
    await fb.A.signOut(fb.auth).catch(() => undefined);
    throw Object.assign(new Error('E-mail ještě není ověřený.'), { code: 'app/unverified' });
  }
  return toUser(cred.user);
}

/** The link to a new password. An e-mail without an account is not told apart (it looks sent). */
export async function resetPassword(email: string): Promise<void> {
  const fb = await auth();
  try {
    await fb.A.sendPasswordResetEmail(fb.auth, normEmail(email));
  } catch (e) {
    if (codeOf(e) === 'auth/user-not-found') return;
    throw e;
  }
}

/**
 * The verification link again – only for whoever knows the password (signed in for it and out again; an
 * account verified meanwhile gets nothing and simply signs in).
 */
export async function resendVerification(email: string, password: string): Promise<void> {
  const fb = await auth();
  const cred = await fb.A.signInWithEmailAndPassword(fb.auth, normEmail(email), password);
  try {
    if (!cred.user.emailVerified) await fb.A.sendEmailVerification(cred.user);
  } finally {
    await fb.A.signOut(fb.auth).catch(() => undefined);
  }
}

/**
 * A new password: the current one is checked first (Firebase wants a recent sign-in). Only of the account `uid` the
 * dialog was opened for – never of one signed in meanwhile from another window (D-225).
 */
export async function changePassword(current: string, next: string, uid: string): Promise<void> {
  const fb = await auth();
  const me = fb.auth.currentUser;
  if (!me?.email) throw new Error('Nejdřív se přihlaste.');
  const still = () => {
    if (fb.auth.currentUser?.uid !== uid) throw new Error('Účet se mezitím změnil – heslo se nezměnilo.');
  };
  still();
  await fb.A.reauthenticateWithCredential(me, fb.A.EmailAuthProvider.credential(me.email, current));
  still();
  await fb.A.updatePassword(me, next);
}
