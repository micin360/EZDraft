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
import { replacing, signedInBy, signingIn, toUser, type CloudUser } from './auth';
import { normEmail } from './people';
import { stripInvisible } from '../shorttext';
import { codeOf } from './autherrors';

/** Firebase's e-mails (verification, reset) and texts in Czech. */
async function auth() {
  const fb = await firebase();
  fb.auth.languageCode = 'cs';
  return fb;
}

/** An attempt with an address; `account`: the one the server gave to it or to another one with the same address. */
type Attempt = { address: string; account?: import('firebase/auth').User };
/** Those going on, the newest last. */
const attempts: Attempt[] = [];
/**
 * `run` as an attempt with `address`; `newest()`: no newer one with it goes on. Only the newest judges the account – one
 * given up while the server didn't answer never refuses the next one (D-232). Only an account not verified yet is
 * refused by `apart` always, and told to all the attempts.
 */
async function attempt<T>(address: string, run: (newest: () => boolean, me: Attempt) => Promise<T>): Promise<T> {
  const me: Attempt = { address };
  attempts.push(me);
  try {
    return await run(() => attempts.filter((a) => a.address === address).slice(-1)[0] === me, me);
  } finally {
    attempts.splice(attempts.indexOf(me), 1);
  }
}

/**
 * The account of `address` for the calls that need it (the verification link), never signed in: whoever is signed in –
 * also from another window meanwhile – stays (D-232).
 */
async function apart(fb: Awaited<ReturnType<typeof auth>>, address: string, run: () => Promise<import('firebase/auth').UserCredential>) {
  let mine: Attempt | null = null;
  const only = new Error('apart');
  const judged = (newest: () => boolean, me: Attempt) => {
    mine = me;
    return signingIn(
      fb,
      async (u) => {
        if (normEmail(u.email ?? '') !== address || (await signedInBy(u)) !== 'password') return; // another sign-in of this window
        // (An older attempt may refuse the account of a newer one, which then isn't asked: told to all of them.)
        for (const a of attempts) if (a.address === address) a.account = u;
        // (One not verified always: the newer attempt may end right now and refuse nobody any more.)
        if (newest() || !u.emailVerified) throw only;
      },
      run,
    );
  };
  try {
    return (await attempt(address, judged)).user;
  } catch (e) {
    // (Refused by another attempt with this address: the account is here all the same.)
    const account = (mine as Attempt | null)?.account;
    if (account && (e === only || codeOf(e) === 'auth/login-blocked')) return account;
    throw e;
  }
}

/**
 * „Vytvořit účet“ (owner's decision 2026-12-22): the answer is always the same, so the form never tells
 * whether the address has an account. A new account gets the verification link and is never signed in here –
 * it works only after the link (the rules let only verified accounts in). An address that already has an
 * account gets the link to a new password instead (its owner learns about the attempt; the form shows the
 * same page). Other errors (no connection, invalid address) are thrown as they are.
 */
export async function signUpEmail(email: string, password: string, name: string): Promise<void> {
  const fb = await auth();
  const address = normEmail(email);
  let user: import('firebase/auth').User;
  try {
    user = await apart(fb, address, () => fb.A.createUserWithEmailAndPassword(fb.auth, address, password));
  } catch (e) {
    if (codeOf(e) !== 'auth/email-already-in-use') throw e;
    await fb.A.sendPasswordResetEmail(fb.auth, address).catch(() => undefined);
    return;
  }
  const display = stripInvisible(name).trim();
  if (display) await fb.A.updateProfile(user, { displayName: display }).catch(() => undefined);
  // Not sent (e.g. the daily limit): signing in later offers to send it again.
  await fb.A.sendEmailVerification(user).catch(() => undefined);
}

const unverified = () => Object.assign(new Error('E-mail ještě není ověřený.'), { code: 'app/unverified' });

/**
 * The account (e-mail not verified yet: not signed in, `app/unverified` – it may not be used yet). `was`: the account
 * signed in that the user knows of (null = nobody) – another one signed in meanwhile stays, OtherAccountError (D-232).
 * `still`: false = the user gave it up meanwhile: nobody is signed in.
 */
export async function signInEmail(email: string, password: string, was: string | null, still: () => boolean = () => true): Promise<CloudUser> {
  const fb = await auth();
  const address = normEmail(email);
  const may = replacing(fb, was);
  let over = false;
  const cred = await attempt(address, (newest) =>
    signingIn(
      fb,
      async (u) => {
        if (normEmail(u.email ?? '') !== address || (await signedInBy(u)) !== 'password' || !newest()) return; // another sign-in of this window
        if (!u.emailVerified) throw unverified();
        await may(u);
        if (over || !still()) throw new Error('Přihlášení bylo zrušeno.'); // (over: told as failed while it was being judged)
      },
      () => fb.A.signInWithEmailAndPassword(fb.auth, address, password),
    ).finally(() => (over = true)),
  ).catch((e) => {
    // Refused by `apart` of an account being created with this address: not verified.
    throw codeOf(e) === 'auth/login-blocked' ? unverified() : e;
  });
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
 * The verification link again – only for whoever knows the password (the account is never signed in for it; an
 * account verified meanwhile gets nothing and simply signs in: false).
 */
export async function resendVerification(email: string, password: string): Promise<boolean> {
  const fb = await auth();
  const address = normEmail(email);
  const user = await apart(fb, address, () => fb.A.signInWithEmailAndPassword(fb.auth, address, password));
  if (user.emailVerified) return false;
  await fb.A.sendEmailVerification(user);
  return true;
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
