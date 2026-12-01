/** Lazily loaded Firebase (the SDK is only downloaded/parsed once the cloud is actually used). */
import { cloudConfig } from './config';

type AppMod = typeof import('firebase/app');
type AuthMod = typeof import('firebase/auth');
type FsMod = typeof import('firebase/firestore');

export interface FirebaseBundle {
  auth: import('firebase/auth').Auth;
  db: import('firebase/firestore').Firestore;
  A: AuthMod;
  F: FsMod;
}

let pending: Promise<FirebaseBundle> | null = null;

/**
 * Set at sign-out: the Firestore cache of the device (documents of the account that signed out) is
 * cleared at the next start, before Firestore is used (#63 follow-up). Kept until it succeeded – with
 * another window of the app open it can't be cleared and is tried again at the next start.
 */
export const CLEAR_CACHE_KEY = 'aidraft.cloud.clearCache';

function clearRequested(): boolean {
  try {
    return localStorage.getItem(CLEAR_CACHE_KEY) === '1';
  } catch {
    return false;
  }
}

export function requestCacheClear() {
  try {
    localStorage.setItem(CLEAR_CACHE_KEY, '1');
  } catch {
    /* storage unavailable: the cache stays (as before) */
  }
}

export function firebase(): Promise<FirebaseBundle> {
  if (!cloudConfig) return Promise.reject(new Error('Cloud není nastavený (chybí .env.local s konfigurací Firebase).'));
  pending ??= (async () => {
    const [appMod, A, F]: [AppMod, AuthMod, FsMod] = await Promise.all([
      import('firebase/app'),
      import('firebase/auth'),
      import('firebase/firestore'),
    ]);
    const app = appMod.initializeApp(cloudConfig!.firebase);
    const auth = A.getAuth(app);
    let db: import('firebase/firestore').Firestore;
    try {
      // Offline cache: edits made without connection are sent when it comes back.
      db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
    } catch {
      db = F.getFirestore(app);
    }
    // Signed out last time: the cache is cleared before Firestore is used (only allowed then).
    if (clearRequested()) {
      try {
        await F.clearIndexedDbPersistence(db);
        localStorage.removeItem(CLEAR_CACHE_KEY);
      } catch {
        /* another window uses it: tried again at the next start */
      }
    }
    return { auth, db, A, F };
  })();
  return pending;
}
