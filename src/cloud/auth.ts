/**
 * Google sign-in + Google Drive access.
 *
 *  - Tauri desktop: Google does not allow sign-in inside embedded web views, so the system browser
 *    is opened (OAuth 2.0 + PKCE) and the redirect comes back to a loopback server on 127.0.0.1
 *    (tauri-plugin-oauth). The ID token signs in to Firebase (identity for shared projects), the
 *    access / refresh token gives access to the user's Google Drive.
 *  - Plain browser (npm run dev): Firebase popup (Drive token valid for ~1 hour, then sign in again).
 *  - iPadOS: needs an iOS OAuth client + custom URL scheme (not wired yet).
 *
 * Drive scope `drive.file`: the app only sees files it created itself (the "AIDraft" folder),
 * never the rest of the user's Drive. It is a non-sensitive scope (no Google verification needed).
 */
import { cloudConfig } from './config';
import { firebase, requestCacheClear } from './firebase';
import { codeOf, OtherAccountError } from './autherrors';
import { isTauri } from '../fileio';
import { currentAccount } from '../local/db';
import { stripInvisible } from '../shorttext';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export interface CloudUser {
  uid: string;
  name: string;
  email: string;
  photo: string | null;
  /** The e-mail is verified (Google accounts always; e-mail + password after the link in the e-mail – D-183). */
  verified: boolean;
  /** Signs in with e-mail and password (D-183). */
  password: boolean;
  /** Google is connected to the account (signed in with it, or Google Disk connected to a password account). */
  google: boolean;
}

const SIGNED_IN_KEY = 'aidraft.cloud.signedIn';
const TOKENS_KEY = 'aidraft.google.tokens';

interface Tokens {
  access: string;
  /** expiry, ms since epoch */
  exp: number;
  refresh?: string;
  /**
   * The Firebase account the tokens were given with (D-080): used only while that account is signed
   * in – never Drive access of another account for this one's data. Missing = an earlier version's.
   */
  uid?: string;
}

/** The stored tokens, only when they are the signed-in account's. */
function accountTokens(t = loadTokens()): Tokens | null {
  const acc = currentAccount();
  return t && acc && t.uid === acc ? t : null;
}

/**
 * Start-up: tokens of an earlier version (no account) become the account restored from the persistent
 * sign-in then – once (the same account they were given to, as it stayed signed in).
 */
export function adoptTokens(uid: string) {
  const t = loadTokens();
  if (t && !t.uid) saveTokens({ ...t, uid });
}

export class DriveAuthError extends Error {
  constructor() {
    super('Pro ukládání na Google Disk je potřeba se znovu přihlásit a povolit přístup k Disku.');
  }
}

export const wasSignedIn = (): boolean => {
  try {
    return localStorage.getItem(SIGNED_IN_KEY) === '1';
  } catch {
    return false;
  }
};

/** Calls `cb` when a sign-in is noted by another window of the same browser or app (#672) – told by the storage, nothing is asked. */
export function onSignedInElsewhere(cb: () => void) {
  window.addEventListener('storage', (e) => {
    if (e.key === SIGNED_IN_KEY && wasSignedIn()) cb();
  });
}

/**
 * Calls `cb` when another window gave the signed-in account access to Drive, or it lost it there (#706). New tokens alone (the
 * hourly refresh) change nothing; signing out is told by Firebase.
 */
export function onDriveAccessElsewhere(cb: () => void) {
  const access = (stored: string | null) => grantsDrive(accountTokens(parseTokens(stored)));
  window.addEventListener('storage', (e) => {
    if (e.key === TOKENS_KEY && wasSignedIn() && access(e.oldValue) !== access(e.newValue)) cb();
  });
}

function remember(on: boolean) {
  try {
    if (on) localStorage.setItem(SIGNED_IN_KEY, '1');
    else localStorage.removeItem(SIGNED_IN_KEY);
  } catch {
    /* ignore */
  }
}

function parseTokens(stored: string | null): Tokens | null {
  try {
    const t = JSON.parse(stored ?? 'null') as Tokens | null;
    return t && t.access ? t : null;
  } catch {
    return null;
  }
}

function loadTokens(): Tokens | null {
  try {
    return parseTokens(localStorage.getItem(TOKENS_KEY));
  } catch {
    return null;
  }
}

function saveTokens(t: Tokens | null) {
  try {
    if (t) localStorage.setItem(TOKENS_KEY, JSON.stringify(t));
    else localStorage.removeItem(TOKENS_KEY);
  } catch {
    /* ignore */
  }
}

const grantsDrive = (t: Tokens | null): boolean => !!t && (!!t.refresh || t.exp > Date.now() + 60_000);

/** Drive can be used without asking the user again. */
export const hasDriveAccess = (): boolean => grantsDrive(accountTokens());

/**
 * A valid Drive access token (refreshed when needed). `forceRefresh` with `rejected` (the token Drive
 * answered 401 to): when another request refreshed meanwhile, its newer token is used, no new refresh.
 */
export async function driveToken(forceRefresh = false, rejected?: string): Promise<string> {
  // Another account's tokens (or none signed in): not used – sign in again to give Drive access.
  const t = accountTokens();
  if (!t) throw new DriveAuthError();
  if (t.exp > Date.now() + 60_000 && (!forceRefresh || (rejected !== undefined && t.access !== rejected))) return t.access;
  if (!t.refresh) throw new DriveAuthError();
  const http = await refreshHttp();
  if (!http) throw new DriveAuthError();
  // One refresh at a time per account and refresh token: concurrent requests share it.
  const key = `${t.uid ?? ''}\n${t.refresh}`;
  let p = refreshing.get(key);
  if (!p) {
    const mine: Promise<string> = refreshToken(t, http).finally(() => {
      if (refreshing.get(key) === mine) refreshing.delete(key);
    });
    p = mine;
    refreshing.set(key, p);
  }
  return p;
}

type Http = (url: string, init: RequestInit) => Promise<Response>;
const refreshing = new Map<string, Promise<string>>();
let REFRESH_MS = 30_000;
let testHttp: Http | null = null;

/** Tests: the token endpoint's transport and the refresh deadline. */
export function setRefreshForTests(http: Http | null, ms = 30_000) {
  testHttp = http;
  REFRESH_MS = ms;
}

async function refreshHttp(): Promise<Http | null> {
  if (testHttp) return testHttp;
  if (!isTauri()) return null;
  return (await import('@tauri-apps/plugin-http')).fetch;
}

export class RefreshTimeout extends Error {
  constructor() {
    super('Google neodpověděl na obnovu přihlášení – zkusí se to znovu.');
  }
}

/** A passing failure of the refresh (Google busy, an unreadable answer): the tokens stay, tried again later. */
export class RefreshFailed extends Error {
  constructor() {
    super('Obnova přihlášení u Googlu se teď nezdařila – zkusí se to znovu.');
  }
}

/** Token endpoint errors that mean the access is gone (sign in again); any other one is passing. */
const SIGN_IN_AGAIN = new Set(['invalid_grant', 'invalid_client', 'unauthorized_client', 'invalid_scope']);

async function refreshToken(t: Tokens, http: Http): Promise<string> {
  // A deadline of its own (D-082): a stuck refresh ends and the next request starts a new one.
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new RefreshTimeout());
    }, REFRESH_MS);
  });
  late.catch(() => undefined);
  const req = (async () => {
    const res = await http('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cloudConfig!.desktopClientId,
        client_secret: cloudConfig!.desktopClientSecret,
        refresh_token: t.refresh!,
        grant_type: 'refresh_token',
      }).toString(),
      signal: ctrl.signal,
    });
    try {
      return (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
    } catch {
      throw new RefreshFailed(); // not JSON (a proxy's or an outage page)
    }
  })();
  req.catch(() => undefined);
  let json: { access_token?: string; expires_in?: number; error?: string };
  try {
    json = await Promise.race([req, late]);
  } finally {
    clearTimeout(timer);
  }
  // The refresh may finish late (a Drive request's deadline ran out meanwhile, D-082): when the stored
  // tokens are no longer the ones it started from (another account signed in, signed out), they stay.
  if (!refreshFor(t, loadTokens())) {
    // The same account signed in again meanwhile: its new tokens are used.
    const now = accountTokens();
    if (now && now.uid === t.uid) {
      if (now.exp > Date.now() + 60_000) return now.access;
      // Its token runs out soon, but it has its own refresh token: refreshed with that one.
      if (now.refresh && now.refresh !== t.refresh) return driveToken(true);
    }
    throw new DriveAuthError();
  }
  if (!json.access_token) {
    if (json.error === 'invalid_grant') saveTokens(null); // revoked by the user
    if (json.error && SIGN_IN_AGAIN.has(json.error)) throw new DriveAuthError();
    throw new RefreshFailed();
  }
  const next: Tokens = { access: json.access_token, exp: Date.now() + (json.expires_in ?? 3600) * 1000, refresh: t.refresh, uid: t.uid };
  saveTokens(next);
  return next.access;
}

/** A refresh started from `before` still applies to the stored tokens `now` (same account and refresh token). */
export function refreshFor(before: { uid?: string; refresh?: string }, now: { uid?: string; refresh?: string } | null): boolean {
  return !!now && now.uid === before.uid && now.refresh === before.refresh;
}

export function toUser(u: Pick<import('firebase/auth').User, 'uid' | 'displayName' | 'email' | 'photoURL' | 'emailVerified' | 'providerData'>): CloudUser {
  const providers = (u.providerData ?? []).map((p) => p?.providerId);
  return {
    uid: u.uid,
    // The account's name is shown in the app: without invisible characters (D-120).
    name: stripInvisible(u.displayName ?? '').trim() || u.email || 'Uživatel',
    email: u.email ?? '',
    photo: u.photoURL,
    verified: !!u.emailVerified,
    password: providers.includes('password'),
    google: providers.includes('google.com'),
  };
}

export async function watchUser(cb: (u: CloudUser | null) => void): Promise<() => void> {
  const fb = await firebase();
  return fb.A.onAuthStateChanged(fb.auth, (u) => {
    // An account whose e-mail is not verified is not signed in for the app (D-183: an e-mail + password
    // account works only after the link in the e-mail; the rules refuse it too).
    const usable = u && u.emailVerified ? u : null;
    remember(!!usable);
    cb(usable ? toUser(usable) : null);
  });
}

/** Firebase looks for an account changed in another window every 0.8 s: within this time it knows of it (D-225). */
export const ACCOUNT_SEEN_MS = 1_200;

type Fb = Awaited<ReturnType<typeof firebase>>;
type FbUser = import('firebase/auth').User;

/**
 * Runs a sign-in of Firebase; `may` decides about its account right before it becomes the signed-in one – in every
 * window. Refused (it throws): nobody is signed in or out, and that error is thrown (D-232). Accounts changed in
 * another window don't go through it – other sign-ins of this window do (Google's window may stay open long): `may` lets
 * those that aren't its own pass.
 */
export async function signingIn<T>(fb: Fb, may: (u: FbUser) => void | Promise<void>, run: () => Promise<T>): Promise<T> {
  let refused: { why: unknown } | null = null;
  const off = fb.A.beforeAuthStateChanged(fb.auth, async (u) => {
    if (!u) return; // signing out
    try {
      await may(u);
    } catch (why) {
      refused = { why };
      throw why;
    }
  });
  try {
    return await run();
  } catch (e) {
    // Firebase's own says only that it was refused. (Another failure: it was another sign-in what `may` refused.)
    throw refused && codeOf(e) === 'auth/login-blocked' ? (refused as { why: unknown }).why : e;
  } finally {
    off();
  }
}

/** How this account is being signed in: `password`, `google.com` … (read from its token, the server isn't asked). */
export const signedInBy = async (u: FbUser): Promise<string | null> => (await u.getIdTokenResult()).signInProvider;

/**
 * For `signingIn`: the account signed in now is replaced only when it is `was`, the one the user knew of when choosing
 * to sign in (null = nobody) – another one stays. The same account signed in meanwhile (another window) is no conflict.
 */
export function replacing(fb: Fb, was: string | null): (u: FbUser) => Promise<void> {
  return async (u) => {
    for (let i = 0; i < 3; i++) {
      const from = Date.now();
      await new Promise((r) => setTimeout(r, ACCOUNT_SEEN_MS));
      if (Date.now() - from < 1.5 * ACCOUNT_SEEN_MS) break; // longer = the window stood still (a message), Firebase too
    }
    await fb.auth.authStateReady(); // the account kept in the browser is known
    const now = fb.auth.currentUser;
    // (One whose e-mail isn't verified is signed in for nobody – see watchUser.)
    if (now?.emailVerified && now.uid !== was && now.uid !== u.uid) throw new OtherAccountError({ uid: now.uid, email: now.email ?? '' });
  };
}

/** Google sign-ins going on. */
let googleRuns = 0;
let lateRefused = false;
/** Google's answer that came after its window was given up (Firebase told of a failure already) signs nobody in (D-232). */
function refuseLate(fb: Fb) {
  if (lateRefused) return;
  lateRefused = true;
  fb.A.beforeAuthStateChanged(fb.auth, async (u) => {
    if (u && !googleRuns && (await signedInBy(u)) === 'google.com') throw new Error('late');
  });
}

/**
 * Signs in with Google. `was`: the account signed in when the user chose it (null = nobody) – only that one is replaced (D-232).
 * `same`: Drive access given again to it – not finished once it isn't signed in (the wait for the system browser is long, D-225).
 */
export async function signIn(was: string | null, same = false): Promise<CloudUser> {
  const fb = await firebase();
  const other = replacing(fb, was);
  let over = false;
  const may = async (u: FbUser) => {
    if ((await signedInBy(u)) !== 'google.com') return; // another sign-in of this window
    await other(u);
    if (over) throw new Error('late'); // told as failed while it was being judged
  };
  let cred: import('firebase/auth').UserCredential;
  if (isTauri()) {
    const t = await desktopGoogleTokens();
    if (same && fb.auth.currentUser?.uid !== was) throw new Error('Mezitím se změnil přihlášený účet. Zkuste to znovu.');
    // Stored only once signed in, with the account: a failed sign-in never leaves another account's
    // tokens behind; an earlier refresh token only when it is the same account's (G4 Z2).
    googleRuns++;
    try {
      cred = await signingIn(fb, may, () => fb.A.signInWithCredential(fb.auth, fb.A.GoogleAuthProvider.credential(t.idToken)));
    } finally {
      googleRuns--;
    }
    const prev = loadTokens();
    const uid = cred.user.uid;
    saveTokens({ access: t.access, exp: Date.now() + t.expiresIn * 1000, refresh: t.refresh ?? (prev?.uid === uid ? prev.refresh : undefined), uid });
  } else {
    const provider = new fb.A.GoogleAuthProvider();
    provider.addScope(DRIVE_SCOPE);
    provider.setCustomParameters({ prompt: 'select_account' });
    refuseLate(fb);
    googleRuns++;
    try {
      cred = await signingIn(fb, may, () => fb.A.signInWithPopup(fb.auth, provider));
    } finally {
      over = true;
      googleRuns--;
    }
    const access = fb.A.GoogleAuthProvider.credentialFromResult(cred)?.accessToken;
    if (access) saveTokens({ access, exp: Date.now() + 3500 * 1000, uid: cred.user.uid });
  }
  remember(true);
  return toUser(cred.user);
}

/**
 * „Připojit Google Disk“ (D-183): Google is linked to the signed-in e-mail + password account – the same
 * account (uid) gets Drive access with the same scope as a Google sign-in (`drive.file`, D-010), its tokens
 * stored with it (D-080). A Google account that already is an account of its own is refused (never merged).
 */
export async function connectGoogle(): Promise<CloudUser> {
  const fb = await firebase();
  const me = fb.auth.currentUser;
  if (!me) throw new Error('Nejdřív se přihlaste.');
  let cred: import('firebase/auth').UserCredential;
  // The wait for the browser may be long: signed out or another account meanwhile (another window) = stop,
  // never tokens saved for an account that is no longer the signed-in one.
  const stillMe = () => {
    if (fb.auth.currentUser?.uid !== me.uid) throw new Error('Mezitím se změnil přihlášený účet. Zkuste to znovu.');
  };
  try {
    if (isTauri()) {
      const t = await desktopGoogleTokens();
      stillMe();
      const google = fb.A.GoogleAuthProvider.credential(t.idToken);
      // Already linked (Drive access given again): a sign-in with the same Google account keeps the uid.
      cred = me.providerData.some((p) => p.providerId === 'google.com') ? await fb.A.reauthenticateWithCredential(me, google) : await fb.A.linkWithCredential(me, google);
      if (cred.user.uid !== me.uid) throw new Error('Google účet patří jinému účtu.');
      stillMe();
      const prev = loadTokens();
      saveTokens({ access: t.access, exp: Date.now() + t.expiresIn * 1000, refresh: t.refresh ?? (prev?.uid === me.uid ? prev.refresh : undefined), uid: me.uid });
    } else {
      const provider = new fb.A.GoogleAuthProvider();
      provider.addScope(DRIVE_SCOPE);
      provider.setCustomParameters({ prompt: 'select_account' });
      cred = me.providerData.some((p) => p.providerId === 'google.com') ? await fb.A.reauthenticateWithPopup(me, provider) : await fb.A.linkWithPopup(me, provider);
      const access = fb.A.GoogleAuthProvider.credentialFromResult(cred)?.accessToken;
      stillMe();
      if (access) saveTokens({ access, exp: Date.now() + 3500 * 1000, uid: me.uid });
    }
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    if (code === 'auth/credential-already-in-use' || code === 'auth/email-already-in-use' || code === 'auth/user-mismatch') {
      throw new Error('Tento účet Google už v EZDraftu používáte samostatně (přihlášením přes Google). Připojte jiný účet Google, nebo se přihlaste přes Google.');
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') throw new Error('Připojení bylo zrušeno.');
    throw e;
  }
  await cred.user.reload().catch(() => undefined);
  stillMe();
  return toUser(fb.auth.currentUser ?? cred.user);
}

/**
 * Signs out the account `uid` only (D-225): false = another one is signed in by now (from another window) – it stays, with
 * its Drive tokens. What the device remembers goes first: afterwards it could be another account's already.
 */
export async function signOutUser(uid: string | null): Promise<boolean> {
  const fb = await firebase();
  const now = fb.auth.currentUser?.uid;
  if (now && now !== uid) return false;
  saveTokens(null);
  remember(false);
  await fb.A.signOut(fb.auth);
  // The account's documents cached by Firestore on this device go at the next start (#63 follow-up).
  requestCacheClear();
  return true;
}

// ------------------------------------------------------------------ desktop OAuth (PKCE + loopback)

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function randomString(n: number): string {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return b64url(a).slice(0, n);
}

const DONE_PAGE = `<!doctype html><meta charset="utf-8"><title>AIDraft</title>
<body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h2>Přihlášení dokončeno</h2><p>Můžete tuto kartu zavřít a vrátit se do AIDraftu.</p></div>`;

interface DesktopTokens {
  idToken: string;
  access: string;
  refresh?: string;
  expiresIn: number;
}

async function desktopGoogleTokens(): Promise<DesktopTokens> {
  const cfg = cloudConfig!;
  if (!cfg.desktopClientId) throw new Error(import.meta.env.DEV ? 'Chybí VITE_GOOGLE_DESKTOP_CLIENT_ID v .env.local (OAuth klient typu „Desktop app“).' : 'Tahle verze EZDraftu neumí přihlášení přes Google.');
  const [{ start, onUrl, cancel }, { openUrl }, { fetch }] = await Promise.all([
    import('@fabianlars/tauri-plugin-oauth'),
    import('@tauri-apps/plugin-opener'),
    import('@tauri-apps/plugin-http'),
  ]);

  const verifier = randomString(64);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = randomString(24);
  const port = await start({ response: DONE_PAGE });
  const redirectUri = `http://127.0.0.1:${port}`;

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.search = new URLSearchParams({
    client_id: cfg.desktopClientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: `openid email profile ${DRIVE_SCOPE}`,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    // offline + consent: Google returns a refresh token, so Drive keeps working after restarts
    access_type: 'offline',
    prompt: 'consent select_account',
  }).toString();

  return new Promise<DesktopTokens>((resolve, reject) => {
    let unlisten: (() => void) | null = null;
    const cleanup = () => {
      clearTimeout(timer);
      unlisten?.();
      cancel(port).catch(() => undefined);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Přihlášení vypršelo (5 minut). Zkuste to znovu.'));
    }, 5 * 60 * 1000);

    onUrl(async (url) => {
      const u = new URL(url);
      if (u.searchParams.get('state') !== state) return;
      cleanup();
      const err = u.searchParams.get('error');
      const code = u.searchParams.get('code');
      if (err || !code) return reject(new Error(err === 'access_denied' ? 'Přihlášení bylo zrušeno.' : `Google odmítl přihlášení (${err ?? 'bez kódu'}).`));
      try {
        const res = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: cfg.desktopClientId,
            client_secret: cfg.desktopClientSecret,
            code,
            code_verifier: verifier,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri,
          }).toString(),
        });
        const json = (await res.json()) as {
          id_token?: string;
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          scope?: string;
          error?: string;
          error_description?: string;
        };
        if (!json.id_token || !json.access_token) throw new Error(json.error_description || json.error || 'Google nevrátil token.');
        if (!json.scope?.includes(DRIVE_SCOPE)) {
          throw new Error('Bez povolení přístupu ke Google Disku nejde projekty ukládat. Při přihlášení prosím zaškrtněte přístup k Disku.');
        }
        resolve({ idToken: json.id_token, access: json.access_token, refresh: json.refresh_token, expiresIn: json.expires_in ?? 3600 });
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    })
      .then((f) => {
        unlisten = f;
        return openUrl(authUrl.toString());
      })
      .catch((e) => {
        cleanup();
        reject(e instanceof Error ? e : new Error(String(e)));
      });
  });
}
