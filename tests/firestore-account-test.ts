// E-mail + password accounts (D-183, src/cloud/account.ts, watchUser in src/cloud/auth.ts) against fake
// Firebase Auth calls (tests/fakes/firebase.ts): creating an account answers the same whether the address
// has an account or not and always ends signed out; an unverified account is never signed in for the app;
// a forgotten password never tells whether the address has an account.
import './offline-setup';
import { authApi, authInstance } from './fakes/firebase';
import type { CloudUser } from '../src/cloud/auth';

// The cloud modules read import.meta.env when they load: set first, then loaded.
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { resendVerification, resetPassword, signInEmail, signUpEmail } = await import('../src/cloud/account');
const { watchUser, wasSignedIn } = await import('../src/cloud/auth');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const err = (code: string) => Object.assign(new Error(code), { code });
const user = (verified: boolean, email = 'nova@example.com') => ({
  uid: 'u-' + email,
  email,
  displayName: null,
  photoURL: null,
  emailVerified: verified,
  providerData: [{ providerId: 'password' }],
});

let log: string[] = [];
/** The fake calls; each test changes only what it needs. */
function setup(o: { create?: () => Promise<unknown>; signIn?: () => Promise<unknown>; verifyMail?: () => Promise<void>; reset?: () => Promise<void>; profile?: () => Promise<void> } = {}) {
  log = [];
  delete authInstance.languageCode;
  Object.assign(authApi, {
    createUserWithEmailAndPassword: async (_a: unknown, e: string, p: string) => {
      log.push(`create ${e} ${p}`);
      return o.create ? o.create() : { user: user(false, e) };
    },
    signInWithEmailAndPassword: async (_a: unknown, e: string, p: string) => {
      log.push(`signin ${e} ${p}`);
      return o.signIn ? o.signIn() : { user: user(true, e) };
    },
    updateProfile: async (_u: unknown, x: { displayName: string }) => {
      log.push(`profile ${x.displayName}`);
      if (o.profile) await o.profile();
    },
    sendEmailVerification: async () => {
      log.push(`verify-mail lang=${String(authInstance.languageCode)}`);
      if (o.verifyMail) await o.verifyMail();
    },
    sendPasswordResetEmail: async (_a: unknown, e: string) => {
      log.push(`reset-mail ${e} lang=${String(authInstance.languageCode)}`);
      if (o.reset) await o.reset();
    },
    signOut: async () => void log.push('signout'),
  });
}
const outcome = async (p: Promise<unknown>) => {
  try {
    return ['ok', await p];
  } catch (e) {
    return ['error', (e as { code?: string }).code];
  }
};

// --- Vytvořit účet ---
setup();
eq('A1 new account: resolves with nothing', await outcome(signUpEmail(' Nova@Example.com ', 'kapr-lampa-17', '  Nová\u200b Autorka ')), ['ok', undefined]);
eq('A1 new account: created (address normalised), named, link sent in Czech, then signed out', log, [
  'create nova@example.com kapr-lampa-17',
  'profile Nová Autorka',
  'verify-mail lang=cs',
  'signout',
]);

setup({ verifyMail: () => Promise.reject(err('auth/quota-exceeded')), profile: () => Promise.reject(err('auth/network-request-failed')) });
eq('A2 link not sent (daily limit) or no name saved: still the same answer', await outcome(signUpEmail('nova@example.com', 'kapr-lampa-17', 'Nová')), ['ok', undefined]);
eq('A2 … and signed out all the same', log.at(-1), 'signout');

setup({ create: () => Promise.reject(err('auth/email-already-in-use')) });
eq('A3 address with an account: the same answer as a new one', await outcome(signUpEmail('Owner@Example.com', 'kapr-lampa-17', 'Někdo')), ['ok', undefined]);
eq('A3 … only the link to a new password goes to the address (Czech); no name, no verification', log, [
  'create owner@example.com kapr-lampa-17',
  'reset-mail owner@example.com lang=cs',
]);

setup({ create: () => Promise.reject(err('auth/email-already-in-use')), reset: () => Promise.reject(err('auth/too-many-requests')) });
eq('A4 address with an account, reset e-mail failing: still the same answer', await outcome(signUpEmail('owner@example.com', 'kapr-lampa-17', '')), ['ok', undefined]);

setup({ create: () => Promise.reject(err('auth/network-request-failed')) });
eq('A5 no connection: told (not the „check your e-mail“ page)', await outcome(signUpEmail('nova@example.com', 'kapr-lampa-17', '')), ['error', 'auth/network-request-failed']);
eq('A5 … nothing sent', log, ['create nova@example.com kapr-lampa-17']);

// --- Přihlásit se ---
setup({ signIn: async () => ({ user: user(false) }) });
eq('B1 unverified account: refused as app/unverified', await outcome(signInEmail('nova@example.com', 'kapr-lampa-17')), ['error', 'app/unverified']);
eq('B1 … and signed out again', log, ['signin nova@example.com kapr-lampa-17', 'signout']);

setup();
const ok = await outcome(signInEmail(' Nova@Example.com', 'kapr-lampa-17'));
eq('B2 verified account: signed in', [ok[0], (ok[1] as CloudUser).uid, (ok[1] as CloudUser).verified, (ok[1] as CloudUser).password], ['ok', 'u-nova@example.com', true, true]);
eq('B2 … stays signed in', log, ['signin nova@example.com kapr-lampa-17']);

setup({ signIn: () => Promise.reject(err('auth/invalid-credential')) });
eq('B3 wrong password: the error as it is (one text for a wrong e-mail or password)', await outcome(signInEmail('nova@example.com', 'x')), ['error', 'auth/invalid-credential']);

// --- Zapomenuté heslo ---
setup({ reset: () => Promise.reject(err('auth/user-not-found')) });
eq('C1 address without an account: looks sent', await outcome(resetPassword('Nikdo@Example.com')), ['ok', undefined]);
eq('C1 … asked for the normalised address in Czech', log, ['reset-mail nikdo@example.com lang=cs']);
setup({ reset: () => Promise.reject(err('auth/network-request-failed')) });
eq('C2 no connection: told', await outcome(resetPassword('nova@example.com')), ['error', 'auth/network-request-failed']);

// --- Poslat odkaz znovu ---
setup({ signIn: async () => ({ user: user(false) }) });
eq('D1 unverified: the link again', await outcome(resendVerification('Nova@example.com', 'kapr-lampa-17')), ['ok', undefined]);
eq('D1 … signed in only for it, then out', log, ['signin nova@example.com kapr-lampa-17', 'verify-mail lang=cs', 'signout']);
setup();
eq('D2 verified meanwhile: nothing sent', await outcome(resendVerification('nova@example.com', 'kapr-lampa-17')), ['ok', undefined]);
eq('D2 … still signed out', log, ['signin nova@example.com kapr-lampa-17', 'signout']);
setup({ signIn: async () => ({ user: user(false) }), verifyMail: () => Promise.reject(err('auth/too-many-requests')) });
eq('D3 link refused (too many): told', await outcome(resendVerification('nova@example.com', 'kapr-lampa-17')), ['error', 'auth/too-many-requests']);
eq('D3 … and signed out all the same', log.at(-1), 'signout');
setup({ signIn: () => Promise.reject(err('auth/invalid-credential')) });
eq('D4 wrong password: nothing sent', await outcome(resendVerification('nova@example.com', 'x')), ['error', 'auth/invalid-credential']);
eq('D4 … no other call', log, ['signin nova@example.com x']);

// --- watchUser: an unverified account is not signed in for the app ---
const hold: { cb: ((u: unknown) => void) | null } = { cb: null };
authApi.onAuthStateChanged = (_a: unknown, cb: (u: unknown) => void) => {
  hold.cb = cb;
  return () => undefined;
};
const seen: (string | null)[] = [];
await watchUser((u) => seen.push(u ? u.uid : null));
const emit = (u: unknown) => hold.cb?.(u);
emit(user(true, 'a@example.com'));
const afterVerified = wasSignedIn();
emit(user(false, 'b@example.com'));
const afterUnverified = wasSignedIn();
emit(null);
eq('E1 verified → the user; unverified → nobody; signed out → nobody', seen, ['u-a@example.com', null, null]);
eq('E1 the „was signed in“ mark only for a verified account', [afterVerified, afterUnverified, wasSignedIn()], [true, false, false]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
