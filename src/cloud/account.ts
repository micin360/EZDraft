/**
 * E-mail + password accounts (D-183) – Firebase Auth on the free Spark plan: create, sign in, forgotten
 * password, verifying the e-mail, changing the password. The same in the browser and in the Tauri app (no
 * OAuth, no system browser). The e-mails Firebase sends (verification, reset) are in Czech.
 *
 * Messages never tell whether an e-mail has an account (one text for a wrong e-mail or password; a reset
 * is „sent“ either way).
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

/** A new account: the name shown to colleagues, then the verification e-mail (a failure to send it is said). */
export async function signUpEmail(email: string, password: string, name: string): Promise<{ user: CloudUser; sent: boolean }> {
  const fb = await auth();
  const cred = await fb.A.createUserWithEmailAndPassword(fb.auth, normEmail(email), password);
  const display = stripInvisible(name).trim();
  if (display) await fb.A.updateProfile(cred.user, { displayName: display }).catch(() => undefined);
  const sent = await fb.A.sendEmailVerification(cred.user).then(
    () => true,
    () => false,
  );
  return { user: toUser(cred.user), sent };
}

export async function signInEmail(email: string, password: string): Promise<CloudUser> {
  const fb = await auth();
  const cred = await fb.A.signInWithEmailAndPassword(fb.auth, normEmail(email), password);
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

/** The verification e-mail again (signed-in account). */
export async function resendVerification(): Promise<void> {
  const fb = await auth();
  const me = fb.auth.currentUser;
  if (!me) throw new Error('Nejdřív se přihlaste.');
  await fb.A.sendEmailVerification(me);
}

/**
 * „Už jsem ověřil“: the account read again from the server and a new ID token taken – the rules see the
 * verified e-mail only in a token issued after it was verified.
 */
export async function refreshAccount(): Promise<CloudUser | null> {
  const fb = await auth();
  const me = fb.auth.currentUser;
  if (!me) return null;
  await me.reload();
  await me.getIdToken(true);
  return toUser(fb.auth.currentUser ?? me);
}

/** A new password: the current one is checked first (Firebase wants a recent sign-in). */
export async function changePassword(current: string, next: string): Promise<void> {
  const fb = await auth();
  const me = fb.auth.currentUser;
  if (!me?.email) throw new Error('Nejdřív se přihlaste.');
  await fb.A.reauthenticateWithCredential(me, fb.A.EmailAuthProvider.credential(me.email, current));
  await fb.A.updatePassword(me, next);
}
